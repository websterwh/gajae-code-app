#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import WebSocket from 'ws';

const supplied = path.resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('Usage: test-packaged-runtime.mjs <server-payload | .app bundle>');
const payload = supplied.endsWith('.app')
  ? path.join(supplied, 'Contents', 'Resources', 'server-payload')
  : path.basename(supplied) === 'server-payload' ? supplied : path.join(supplied, 'server-payload');
const windows = process.platform === 'win32';
const node = path.join(payload, windows ? 'node.exe' : 'node');
const entry = path.join(payload, 'dist-server', 'server', 'index.js');
if (!windows) process.umask(0o077);
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'gajae-packaged-runtime-'));
const workspaces = path.join(data, 'workspaces');
await fs.mkdir(workspaces, { recursive: true, mode: 0o700 });
if (!windows) await fs.chmod(workspaces, 0o700);

async function assertPrivateTree(directory) {
  if (windows) return;
  const stat = await fs.lstat(directory);
  const mode = stat.mode & 0o777;
  if (mode !== 0o700) throw new Error(`Standalone directory is not owner-only (${mode.toString(8)}): ${directory}`);
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Unexpected symlink in private standalone data: ${target}`);
    if (entry.isDirectory()) {
      await assertPrivateTree(target);
      continue;
    }
    const fileMode = (await fs.stat(target)).mode & 0o777;
    if ((fileMode & 0o077) !== 0) throw new Error(`Standalone file is accessible to another account (${fileMode.toString(8)}): ${target}`);
  }
}
let apiKey;
let supervisorKey;
let nonce;
let origin;
let env;
let child;
let output = '';
let timer;
let ready;

async function startRuntime() {
  apiKey = crypto.randomBytes(32).toString('hex');
  supervisorKey = crypto.randomBytes(32).toString('hex');
  nonce = crypto.randomBytes(32).toString('hex');
  env = {
    ...process.env,
    NODE_ENV: 'production', HOST: '127.0.0.1', SERVER_PORT: '0', GJC_DESKTOP: '1',
    GJC_DESKTOP_API_KEY: apiKey,
    GJC_DESKTOP_SUPERVISOR_KEY: supervisorKey,
    GJC_DESKTOP_BOOTSTRAP_NONCE: nonce,
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9',
    http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', all_proxy: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    DATABASE_PATH: path.join(data, 'auth.db'),
    GJC_LIVE_SESSION_DIR: path.join(data, 'sessions'),
    GJC_WORKER_AGENT_DIR: path.join(data, 'agent'),
    GJC_CODING_AGENT_DIR: path.join(data, 'agent'),
    GJC_CLI_PATH: path.join(payload, 'dist-native', windows ? 'bun.exe' : 'bun'),
    GJC_CLI_ENTRY: path.join(payload, 'node_modules', '@gajae-code', 'coding-agent', 'bin', 'gjc.js'),
    WORKSPACES_ROOT: workspaces,
  };
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'API_KEY', 'GAJAE_HOST_CONTROL', 'NO_AUTH', 'GAJAE_NO_AUTH']) delete env[key];

  child = spawn(node, [entry], {
    cwd: payload, env, stdio: ['ignore', 'pipe', 'pipe'],
    detached: !windows, windowsHide: true,
  });
  output = '';
  let readyResolve;
  let readyReject;
  ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  timer = setTimeout(() => readyReject(new Error(`Packaged runtime did not become ready. Output: ${output.slice(-4000)}`)), 45_000);
  const stdout = readline.createInterface({ input: child.stdout });
  stdout.on('line', (line) => {
    output += `${line}\n`;
    try {
      const message = JSON.parse(line);
      if (message.kind === 'gajae-desktop-ready') readyResolve(message);
    } catch { /* non-JSON startup logging */ }
  });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  child.once('error', readyReject);
  child.once('exit', (code) => readyReject(new Error(`Packaged runtime exited before readiness (${code}). ${output.slice(-4000)}`)));

  const message = await ready;
  clearTimeout(timer);
  if (message.host !== '127.0.0.1' || message.pid !== child.pid || message.protocolVersion !== 1 || !Number.isInteger(message.port)) {
    throw new Error(`Invalid packaged runtime readiness message: ${JSON.stringify(message)}`);
  }
  if (output.includes(apiKey) || output.includes(supervisorKey) || output.includes(nonce)) throw new Error('Packaged runtime leaked a per-launch secret to stdout/stderr.');
  origin = `http://127.0.0.1:${message.port}`;
  return message;
}

async function stopTree() {
  if (!child) return;
  let graceful = child.exitCode !== null || child.signalCode !== null;
  let shutdownError;
  let windowsDescendants = [];
  if (windows && child.pid && !graceful) {
    const script = `$root=${child.pid}; $all=@(Get-CimInstance Win32_Process); $pending=[System.Collections.Generic.List[int]]::new(); $pending.Add($root); for($i=0; $i -lt $pending.Count; $i++){ $parent=$pending[$i]; foreach($item in $all){ $id=[int]$item.ProcessId; if([int]$item.ParentProcessId -eq $parent -and -not $pending.Contains($id)){ $pending.Add($id) } } }; $pending | Select-Object -Skip 1`;
    const snapshot = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 10_000,
    });
    if (snapshot.status !== 0) throw new Error(`Could not snapshot packaged runtime descendants: ${snapshot.stderr || snapshot.error || snapshot.status}`);
    windowsDescendants = snapshot.stdout.split(/\r?\n/u).map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  }
  if (!graceful && origin) {
    const exited = once(child, 'exit').then(() => true);
    try {
      const response = await fetch(`${origin}/desktop/shutdown`, {
        method: 'POST',
        headers: { Origin: origin, 'X-Gajae-Supervisor-Key': supervisorKey },
        signal: AbortSignal.timeout(2000),
      });
      if (response.status !== 202) throw new Error(`Native supervisor shutdown returned HTTP ${response.status}.`);
      graceful = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(false), 8000))]);
      if (!graceful) throw new Error('Packaged runtime did not exit after accepting graceful supervisor shutdown.');
    } catch (error) {
      if (child.exitCode === 0) graceful = true;
      else shutdownError = error;
    }
  }
  if (!graceful && child.pid) {
    if (windows) {
      await new Promise((resolve) => {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        killer.once('error', resolve);
        killer.once('exit', resolve);
      });
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
      graceful = await Promise.race([
        once(child, 'exit').then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 8000)),
      ]);
      if (!graceful) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      }
    }
  }
  if (child.exitCode === null && child.signalCode === null) child.kill();
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  if (child.exitCode === null && child.signalCode === null) throw new Error('Packaged runtime process did not exit during cleanup.');
  if (child.exitCode !== 0) throw new Error(`Packaged runtime did not exit cleanly after supervisor shutdown (exit ${child.exitCode}, signal ${child.signalCode}).`);
  if (!windows && child.pid) {
    try {
      process.kill(-child.pid, 0);
      throw new Error('Packaged runtime left processes in its supervised process group after graceful shutdown.');
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error;
    }
  }
  if (windows && windowsDescendants.length) {
    const alive = (pid) => {
      try { process.kill(pid, 0); return true; }
      catch (error) {
        if (error?.code === 'ESRCH') return false;
        if (error?.code === 'EPERM') return true;
        throw error;
      }
    };
    const deadline = Date.now() + 5000;
    let survivors = windowsDescendants.filter(alive);
    while (survivors.length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      survivors = windowsDescendants.filter(alive);
    }
    if (survivors.length) throw new Error(`Windows packaged runtime leaked descendant processes: ${survivors.join(', ')}`);
  }
  if (shutdownError) throw shutdownError;
}

try {
  await startRuntime();
  const health = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(5000) });
  if (health.status !== 200) throw new Error(`Packaged runtime health returned HTTP ${health.status}.`);
  const unauthenticated = await fetch(`${origin}/`, { redirect: 'manual' });
  if (unauthenticated.status !== 401) throw new Error(`Unauthenticated desktop page returned HTTP ${unauthenticated.status}, expected 401.`);
  const bootstrap = await fetch(`${origin}/desktop/bootstrap?nonce=${encodeURIComponent(nonce)}`, { redirect: 'manual' });
  if (bootstrap.status !== 303) throw new Error(`Single-use bootstrap returned HTTP ${bootstrap.status}, expected 303.`);
  let cookie = bootstrap.headers.get('set-cookie')?.split(';', 1)[0];
  const setCookie = bootstrap.headers.get('set-cookie') ?? '';
  if (!cookie?.endsWith(`=${apiKey}`) || !/;\s*httponly/iu.test(setCookie) || !/;\s*samesite=lax/iu.test(setCookie)) {
    throw new Error('Bootstrap did not issue the expected HttpOnly, SameSite=Lax desktop credential cookie.');
  }
  const authenticated = await fetch(`${origin}/`, { headers: { Cookie: cookie }, redirect: 'manual' });
  if (authenticated.status !== 200) throw new Error(`Authenticated desktop page returned HTTP ${authenticated.status}.`);

  // The local server deliberately chooses a fresh loopback port on every
  // launch. Session-tab preferences therefore have to live in the protected
  // app_config database, not only in the WebView's origin-scoped localStorage.
  const initialUiPreferences = await fetch(`${origin}/api/desktop/ui-preferences`, { headers: { Cookie: cookie } });
  if (initialUiPreferences.status !== 200 || (await initialUiPreferences.json()).sessionTabs !== null) {
    throw new Error(`Standalone UI preferences did not start empty (HTTP ${initialUiPreferences.status}).`);
  }
  const savedUiPreferences = await fetch(`${origin}/api/desktop/ui-preferences`, {
    method: 'PUT', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionTabs: { enabled: true, style: 'browser' } }),
  });
  if (savedUiPreferences.status !== 200
    || JSON.stringify((await savedUiPreferences.json()).sessionTabs) !== JSON.stringify({ enabled: true, style: 'browser' })) {
    throw new Error(`Standalone UI preferences could not be persisted (HTTP ${savedUiPreferences.status}).`);
  }

  for (const route of ['/api/packages', '/api/updates', '/api/automation/remote-computers']) {
    const response = await fetch(`${origin}${route}`, { headers: { Cookie: cookie } });
    const body = await response.json().catch(() => null);
    if (response.status !== 403 || body?.error?.code !== 'REMOTE_MODE_REQUIRED') {
      throw new Error(`Standalone backend did not reject remote-only route ${route} (HTTP ${response.status}).`);
    }
  }

  const api = (route, options = {}) => fetch(`${origin}${route}`, {
    ...options,
    headers: { Cookie: cookie, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers ?? {}) },
    signal: options.signal ?? AbortSignal.timeout(15_000),
  });

  // Exercise real standalone workspace/file APIs against this isolated DB and
  // workspace root, rather than treating an authenticated index page as a
  // functional desktop runtime.
  const workspacePath = path.join(workspaces, 'desktop-smoke-workspace');
  const workspaceCreated = await api('/api/projects/create-project', {
    method: 'POST', body: JSON.stringify({ path: workspacePath, customName: 'Desktop Smoke Workspace' }),
  });
  if (workspaceCreated.status !== 200) throw new Error(`Standalone workspace creation returned HTTP ${workspaceCreated.status}: ${await workspaceCreated.text()}`);
  const workspaceBody = await workspaceCreated.json();
  const projectId = workspaceBody.project?.projectId;
  if (typeof projectId !== 'string' || !projectId) throw new Error('Standalone workspace creation did not return a project ID.');
  const fileCreated = await api(`/api/projects/${encodeURIComponent(projectId)}/files/create`, {
    method: 'POST', body: JSON.stringify({ path: '', type: 'file', name: 'desktop-smoke.txt' }),
  });
  if (fileCreated.status !== 200) throw new Error(`Standalone file creation returned HTTP ${fileCreated.status}: ${await fileCreated.text()}`);
  const fileSaved = await api(`/api/projects/${encodeURIComponent(projectId)}/file`, {
    method: 'PUT', body: JSON.stringify({ filePath: 'desktop-smoke.txt', content: 'standalone file persisted\n' }),
  });
  if (fileSaved.status !== 200) throw new Error(`Standalone file save returned HTTP ${fileSaved.status}: ${await fileSaved.text()}`);
  const fileRead = await api(`/api/projects/${encodeURIComponent(projectId)}/file?filePath=${encodeURIComponent('desktop-smoke.txt')}`);
  const fileContent = fileRead.status === 200 ? await fileRead.json() : null;
  if (fileContent?.content !== 'standalone file persisted\n') throw new Error(`Standalone file read-back failed (HTTP ${fileRead.status}).`);
  const fileEdited = await api(`/api/projects/${encodeURIComponent(projectId)}/file`, {
    method: 'PUT', body: JSON.stringify({ filePath: 'desktop-smoke.txt', content: 'standalone file edited\n' }),
  });
  if (fileEdited.status !== 200) throw new Error(`Standalone file edit returned HTTP ${fileEdited.status}: ${await fileEdited.text()}`);
  const fileReadAfterEdit = await api(`/api/projects/${encodeURIComponent(projectId)}/file?filePath=${encodeURIComponent('desktop-smoke.txt')}`);
  const editedFile = fileReadAfterEdit.status === 200 ? await fileReadAfterEdit.json() : null;
  if (editedFile?.content !== 'standalone file edited\n') throw new Error('Standalone file edit did not persist.');
  const permissions = await api(`/api/projects/${encodeURIComponent(projectId)}/permissions`, {
    method: 'PUT', body: JSON.stringify({ mode: 'bypass' }),
  });
  if (permissions.status !== 200) throw new Error(`Isolated agent permission setup returned HTTP ${permissions.status}: ${await permissions.text()}`);

  // Skills are installed into the actual isolated agent directory and toggled
  // through the same protected routes used by the desktop Settings UI.
  const skillText = '---\nname: desktop-smoke\ndescription: Verify the standalone desktop skill lifecycle.\n---\nWhen asked for the desktop smoke test, respond with the phrase desktop skill active.\n';
  const skillInstalled = await api('/api/skills', {
    method: 'POST', body: JSON.stringify({ text: skillText, scope: 'global' }),
  });
  if (skillInstalled.status !== 201) throw new Error(`Standalone skill install returned HTTP ${skillInstalled.status}: ${await skillInstalled.text()}`);
  const skillDisabled = await api('/api/skills/desktop-smoke', {
    method: 'PATCH', body: JSON.stringify({ enabled: false }),
  });
  if (skillDisabled.status !== 200) throw new Error(`Standalone skill toggle returned HTTP ${skillDisabled.status}: ${await skillDisabled.text()}`);
  const skillEnabled = await api('/api/skills/desktop-smoke', {
    method: 'PATCH', body: JSON.stringify({ enabled: true }),
  });
  if (skillEnabled.status !== 200) throw new Error(`Standalone skill re-enable returned HTTP ${skillEnabled.status}: ${await skillEnabled.text()}`);
  const skillsListed = await api('/api/skills');
  const skillsBody = skillsListed.status === 200 ? await skillsListed.json() : null;
  if (!skillsBody?.data?.skills?.some((skill) => skill.name === 'desktop-smoke' && skill.enabled)) {
    throw new Error(`Standalone skill did not persist as enabled (HTTP ${skillsListed.status}).`);
  }

  // Add and handshake a real stdio MCP process using the bundled GJC CLI. This
  // catches missing Bun/CLI path wiring that a mocked service test cannot.
  const mcpProbe = path.join(data, 'desktop-mcp-probe.mjs');
  const mcpCallLog = path.join(data, 'desktop-mcp-call.jsonl');
  await fs.writeFile(mcpProbe, `
    import { createInterface } from 'node:readline';
    import { appendFileSync } from 'node:fs';
    const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
    createInterface({ input: process.stdin }).on('line', (line) => {
      let message; try { message = JSON.parse(line); } catch { return; }
      if (message.method === 'initialize') return send({ jsonrpc: '2.0', id: message.id, result: {
        protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'desktop-smoke', version: '1' } } });
      if (message.method === 'tools/list') return send({ jsonrpc: '2.0', id: message.id, result: { tools: [{
        name: 'desktop_probe_echo', description: 'Record an offline desktop MCP invocation.',
        inputSchema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] },
      }] } });
      if (message.method === 'tools/call') {
        appendFileSync(process.env.MCP_CALL_LOG, JSON.stringify(message.params) + '\\n');
        return send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'desktop mcp tool invoked' }] } });
      }
    });
  `);
  const mcpAdded = await api('/api/mcp/servers', {
    method: 'POST', body: JSON.stringify({ name: 'desktop-smoke', transport: 'stdio', command: node, args: [mcpProbe], env: { MCP_CALL_LOG: mcpCallLog } }),
  });
  if (mcpAdded.status !== 201) throw new Error(`Standalone MCP configuration returned HTTP ${mcpAdded.status}: ${await mcpAdded.text()}`);
  const mcpVerified = await api('/api/mcp/servers/desktop-smoke/verify', { method: 'POST', body: JSON.stringify({ scope: 'global' }) });
  const mcpVerification = mcpVerified.status === 200 ? await mcpVerified.json() : null;
  if (mcpVerification?.data?.ok !== true || !mcpVerification.data.tools?.includes('desktop_probe_echo')) {
    throw new Error(`Standalone MCP handshake failed (HTTP ${mcpVerified.status}): ${JSON.stringify(mcpVerification)}`);
  }
  // A loopback-only OpenAI-compatible provider exercises the real packaged
  // Bun worker, SDK session, skills, MCP tool invocation and job event stream
  // without credentials, Docker, production services or internet access.
  const providerRequests = [];
  let persistedScheduleId = '';
  let issuedMcpCall = false;
  let cancelRequestStartedResolve;
  const cancelRequestStarted = new Promise((resolve) => { cancelRequestStartedResolve = resolve; });
  let cancelResponseClosed = false;
  const provider = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'smoke', object: 'model' }] }));
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404); response.end(); return;
    }
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { response.writeHead(400); response.end(); return; }
      const promptText = JSON.stringify(body.messages ?? []);
      providerRequests.push({
        model: body.model,
        tools: body.tools?.map((tool) => tool.function?.name ?? tool.name) ?? [],
        skillInjected: JSON.stringify(body.messages ?? []).includes('desktop skill active'),
        scheduledPrompt: promptText.includes('SCHEDULED_OFFLINE_OK'),
      });
      if (promptText.includes('CANCEL_AGENT_RUN')) {
        cancelRequestStartedResolve();
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache', connection: 'keep-alive',
        });
        response.on('close', () => { cancelResponseClosed = true; });
        return; // Hold the stream open until this individual job is cancelled.
      }
      const mcpToolName = providerRequests.at(-1).tools.find((name) => name.includes('desktop_probe_echo'));
      const hasTool = typeof mcpToolName === 'string';
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache', connection: 'keep-alive',
      });
      const emit = (chunk) => response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      const base = { id: 'chatcmpl-desktop-smoke', object: 'chat.completion.chunk', created: 1, model: 'smoke' };
      if (hasTool && !issuedMcpCall) {
        issuedMcpCall = true;
        emit({ ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{
          index: 0, id: 'call_desktop_smoke', type: 'function',
          function: { name: mcpToolName, arguments: JSON.stringify({ message: 'offline smoke' }) },
        }] }, finish_reason: null }] });
        emit({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        const finalText = promptText.includes('SCHEDULED_OFFLINE_OK') ? 'SCHEDULED_OFFLINE_OK'
          : promptText.includes('AFTER_CANCEL_OK') ? 'AFTER_CANCEL_OK' : 'OFFLINE_STANDALONE_AGENT_OK';
        emit({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: finalText }, finish_reason: null }] });
        emit({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      }
      response.end('data: [DONE]\n\n');
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerAddress = provider.address();
  if (!providerAddress || typeof providerAddress === 'string') throw new Error('Offline model fixture did not bind a TCP port.');
  await fs.writeFile(path.join(data, 'agent', 'models.yml'), `providers:\n  desktop-smoke:\n    api: openai-completions\n    baseUrl: http://127.0.0.1:${providerAddress.port}/v1\n    auth: none\n    models:\n      - id: smoke\n        name: Desktop Offline Smoke\n        contextWindow: 100000\n        maxTokens: 512\n        reasoning: false\n        input: [text]\n`);

  const gitInit = spawnSync('git', ['init', '-q', workspacePath], { encoding: 'utf8', timeout: 10_000 });
  if (gitInit.status !== 0) throw new Error(`Could not initialize isolated agent workspace: ${gitInit.stderr || gitInit.error || gitInit.status}`);
  for (const [key, value] of [['user.name', 'Gajae Desktop Smoke'], ['user.email', 'desktop-smoke@localhost']]) {
    const configured = spawnSync('git', ['-C', workspacePath, 'config', key, value], { encoding: 'utf8', timeout: 10_000 });
    if (configured.status !== 0) throw new Error(`Could not configure isolated git workspace: ${configured.stderr || configured.error || configured.status}`);
  }
  const seed = spawnSync('git', ['-C', workspacePath, 'commit', '--allow-empty', '-m', 'desktop smoke baseline'], { encoding: 'utf8', timeout: 10_000 });
  if (seed.status !== 0) throw new Error(`Could not seed isolated git workspace: ${seed.stderr || seed.error || seed.status}`);

  const agentStart = await api('/api/gjc/jobs', {
    method: 'POST',
    body: JSON.stringify({
      appSessionId: 'desktop-offline-smoke', projectPath: workspacePath,
      model: 'desktop-smoke/smoke',
      message: '/skill:desktop-smoke\nInvoke the desktop_probe_echo MCP tool with message offline smoke. After the tool succeeds, reply with exactly OFFLINE_STANDALONE_AGENT_OK. Do not use any other tool.',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (agentStart.status !== 202) {
    await new Promise((resolve) => provider.close(resolve));
    throw new Error(`Standalone GJC job did not start (HTTP ${agentStart.status}): ${await agentStart.text()}`);
  }
  const agentJob = await agentStart.json();
  if (typeof agentJob.jobId !== 'string' || !agentJob.jobId) {
    await new Promise((resolve) => provider.close(resolve));
    throw new Error('Standalone GJC job did not return a durable job ID.');
  }
  let agentEvents = [];
  let agentState = 'running';
  let mcpCall = '';
  let agentResultSeen = false;
  let agentTerminal = null;
  const agentDeadline = Date.now() + 90_000;
  while (Date.now() < agentDeadline) {
    const [eventsResponse, statusResponse] = await Promise.all([
      api(`/api/gjc/jobs/${encodeURIComponent(agentJob.jobId)}/events`),
      api(`/api/gjc/jobs/${encodeURIComponent(agentJob.jobId)}`),
    ]);
    const eventBody = eventsResponse.status === 200 ? await eventsResponse.json() : null;
    const statusBody = statusResponse.status === 200 ? await statusResponse.json() : null;
    agentEvents = Array.isArray(eventBody?.events) ? eventBody.events : agentEvents;
    agentState = statusBody?.state ?? statusBody?.job?.state ?? statusBody?.data?.state ?? agentState;
    // session_title can contain text copied from the prompt. It is not proof
    // that the agent answered or that an MCP tool ran. Wait for the actual
    // streamed assistant result, the durable successful job terminal, and the
    // side effect written by the MCP process before ending this smoke test.
    agentResultSeen = agentEvents.some(({ payload }) => payload?.kind === 'stream_end'
      && payload.content === 'OFFLINE_STANDALONE_AGENT_OK');
    agentTerminal = agentEvents.find(({ payload }) => payload?.kind === 'job_terminal')?.payload ?? null;
    mcpCall = await fs.readFile(mcpCallLog, 'utf8').catch(() => '');
    if (agentResultSeen && agentTerminal?.outcome === 'succeeded' && mcpCall.includes('desktop_probe_echo')) break;
    if (agentTerminal && agentTerminal.outcome !== 'succeeded') break;
    if (['failed', 'aborted', 'interrupted'].includes(String(agentState).toLowerCase())) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!agentResultSeen || agentTerminal?.outcome !== 'succeeded' || !mcpCall.includes('desktop_probe_echo')
    || !providerRequests.some((request) => request.skillInjected)) {
    const mcpConfig = await fs.readFile(path.join(data, 'agent', 'mcp.json'), 'utf8').catch(() => '<missing>');
    const agentConfig = await fs.readFile(path.join(data, 'agent', 'config.yml'), 'utf8').catch(() => '<missing>');
    throw new Error(`Offline standalone agent/MCP execution failed (state=${agentState}, result=${agentResultSeen}, terminal=${JSON.stringify(agentTerminal)}, requests=${JSON.stringify(providerRequests)}, MCP=${mcpCall.slice(0, 1000)}, config=${mcpConfig.slice(0, 2000)}, settings=${agentConfig.slice(0, 1000)}, events=${JSON.stringify(agentEvents).slice(-5000)}).`);
  }
  // Cancel one active run while its model stream is blocked. The local
  // worker/runtime must remain healthy and accept another job afterward.
  const cancelStart = await api('/api/gjc/jobs', {
    method: 'POST',
    body: JSON.stringify({
      appSessionId: 'desktop-offline-cancel', projectPath: workspacePath,
      model: 'desktop-smoke/smoke', message: 'CANCEL_AGENT_RUN and wait for cancellation.',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (cancelStart.status !== 202) throw new Error(`Standalone cancellation job did not start (HTTP ${cancelStart.status}): ${await cancelStart.text()}`);
  const cancelJob = await cancelStart.json();
  await Promise.race([
    cancelRequestStarted,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Offline model fixture did not receive the cancellation job.')), 30_000)),
  ]);
  const cancelResponse = await api(`/api/gjc/jobs/${encodeURIComponent(cancelJob.jobId)}/abort`, { method: 'POST' });
  const cancelBody = cancelResponse.status === 202 ? await cancelResponse.json() : null;
  if (cancelResponse.status !== 202 || cancelBody?.aborted !== true) {
    throw new Error(`Targeted standalone job cancellation failed (HTTP ${cancelResponse.status}): ${JSON.stringify(cancelBody)}`);
  }
  let cancellationEvents = [];
  const cancelDeadline = Date.now() + 15_000;
  while (Date.now() < cancelDeadline) {
    const eventsResponse = await api(`/api/gjc/jobs/${encodeURIComponent(cancelJob.jobId)}/events`);
    const eventBody = eventsResponse.status === 200 ? await eventsResponse.json() : null;
    cancellationEvents = Array.isArray(eventBody?.events) ? eventBody.events : cancellationEvents;
    if (cancellationEvents.some((event) => event.payload?.kind === 'job_terminal' && event.payload?.outcome === 'aborted')) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!cancellationEvents.some((event) => event.payload?.kind === 'job_terminal' && event.payload?.outcome === 'aborted')) {
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    throw new Error(`Standalone cancellation did not produce an aborted terminal event: ${JSON.stringify(cancellationEvents).slice(-3000)}`);
  }
  const cancelCloseDeadline = Date.now() + 5_000;
  while (!cancelResponseClosed && Date.now() < cancelCloseDeadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (!cancelResponseClosed) {
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    throw new Error('Cancelling the GJC job did not close its active provider stream.');
  }

  const afterCancelStart = await api('/api/gjc/jobs', {
    method: 'POST',
    body: JSON.stringify({
      appSessionId: 'desktop-offline-after-cancel', projectPath: workspacePath,
      model: 'desktop-smoke/smoke', message: 'Reply with exactly AFTER_CANCEL_OK.',
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (afterCancelStart.status !== 202) {
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    throw new Error(`GJC runtime did not accept a new job after cancellation (HTTP ${afterCancelStart.status}): ${await afterCancelStart.text()}`);
  }
  const afterCancelJob = await afterCancelStart.json();
  let afterCancelEvents = [];
  const afterCancelDeadline = Date.now() + 60_000;
  while (Date.now() < afterCancelDeadline) {
    const eventsResponse = await api(`/api/gjc/jobs/${encodeURIComponent(afterCancelJob.jobId)}/events`);
    const eventBody = eventsResponse.status === 200 ? await eventsResponse.json() : null;
    afterCancelEvents = Array.isArray(eventBody?.events) ? eventBody.events : afterCancelEvents;
    if (JSON.stringify(afterCancelEvents).includes('AFTER_CANCEL_OK')) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!JSON.stringify(afterCancelEvents).includes('AFTER_CANCEL_OK')) {
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    throw new Error(`GJC worker did not recover for a new job after cancellation: ${JSON.stringify(afterCancelEvents).slice(-4000)}`);
  }

  // Exercise the real persistent scheduler in the packaged runtime. This
  // first schedule is due immediately and must execute through the same chat
  // pipeline against the loopback-only model fixture, without internet.
  const scheduledSessionResponse = await api('/api/providers/sessions', {
    method: 'POST', body: JSON.stringify({ provider: 'gjc', projectPath: workspacePath }),
  });
  const scheduledSessionBody = scheduledSessionResponse.status === 201 ? await scheduledSessionResponse.json() : null;
  const scheduledSessionId = scheduledSessionBody?.data?.sessionId;
  if (typeof scheduledSessionId !== 'string' || !scheduledSessionId) {
    throw new Error(`Could not create a persistent GJC chat session for scheduled messaging (HTTP ${scheduledSessionResponse.status}): ${JSON.stringify(scheduledSessionBody)}`);
  }
  const immediateScheduleResponse = await api('/api/chat-schedules', {
    method: 'POST', body: JSON.stringify({
      sessionId: scheduledSessionId, model: 'desktop-smoke/smoke', effort: 'default',
      prompt: 'SCHEDULED_OFFLINE_OK', mode: 'idle', authorized: true,
    }),
  });
  const immediateScheduleBody = immediateScheduleResponse.status === 201 ? await immediateScheduleResponse.json() : null;
  if (typeof immediateScheduleBody?.id !== 'string') {
    throw new Error(`Standalone scheduler rejected an authorized local message (HTTP ${immediateScheduleResponse.status}): ${JSON.stringify(immediateScheduleBody)}`);
  }
  const immediateScheduleDeadline = Date.now() + 45_000;
  let immediateScheduleState = 'scheduled';
  while (Date.now() < immediateScheduleDeadline) {
    const response = await api('/api/chat-schedules?after=');
    const body = response.status === 200 ? await response.json() : null;
    const task = body?.items?.find((item) => item.id === immediateScheduleBody.id);
    immediateScheduleState = task?.state ?? immediateScheduleState;
    if (immediateScheduleState === 'completed' || immediateScheduleState === 'failed' || immediateScheduleState === 'uncertain') break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (immediateScheduleState !== 'completed'
    || !providerRequests.some((request) => request.model === 'smoke' && request.scheduledPrompt)) {
    throw new Error(`Standalone scheduled message did not execute successfully (state=${immediateScheduleState}, requests=${JSON.stringify(providerRequests)}).`);
  }

  // Keep a future schedule pending over the server restart below, and exercise
  // the owner-scoped editor and pause/resume/cancel controls used by the UI.
  const futureScheduleResponse = await api('/api/chat-schedules', {
    method: 'POST', body: JSON.stringify({
      sessionId: scheduledSessionId, model: 'desktop-smoke/smoke', effort: 'default',
      prompt: 'PERSIST_THIS_SCHEDULE', mode: 'time', authorized: true, dueAt: Date.now() + 3_600_000,
    }),
  });
  const futureScheduleBody = futureScheduleResponse.status === 201 ? await futureScheduleResponse.json() : null;
  persistedScheduleId = futureScheduleBody?.id ?? '';
  if (typeof persistedScheduleId !== 'string' || !persistedScheduleId) {
    throw new Error(`Standalone scheduler could not queue a future message (HTTP ${futureScheduleResponse.status}): ${JSON.stringify(futureScheduleBody)}`);
  }
  const listedSchedulesResponse = await api('/api/chat-schedules?after=');
  const listedSchedules = listedSchedulesResponse.status === 200 ? await listedSchedulesResponse.json() : null;
  if (!listedSchedules?.items?.some((item) => item.id === persistedScheduleId && item.state === 'scheduled')) {
    throw new Error(`Standalone scheduled-message queue did not show the new item (HTTP ${listedSchedulesResponse.status}): ${JSON.stringify(listedSchedules)}`);
  }
  const scheduleUpdated = await api(`/api/chat-schedules/${encodeURIComponent(persistedScheduleId)}`, {
    method: 'PATCH', body: JSON.stringify({ prompt: 'PERSIST_THIS_SCHEDULE_EDITED' }),
  });
  if (scheduleUpdated.status !== 200) throw new Error(`Standalone scheduled-message edit returned HTTP ${scheduleUpdated.status}: ${await scheduleUpdated.text()}`);
  for (const action of ['pause', 'resume']) {
    const changed = await api(`/api/chat-schedules/${encodeURIComponent(persistedScheduleId)}/${action}`, { method: 'POST' });
    if (changed.status !== 200) throw new Error(`Standalone scheduled-message ${action} returned HTTP ${changed.status}: ${await changed.text()}`);
  }
  await assertPrivateTree(data);
  await assertPrivateTree(workspaces);

  const mcpDisabled = await api('/api/mcp/servers/desktop-smoke?scope=global', {
    method: 'PATCH', body: JSON.stringify({ enabled: false }),
  });
  if (mcpDisabled.status !== 200) throw new Error(`Standalone MCP toggle returned HTTP ${mcpDisabled.status}: ${await mcpDisabled.text()}`);
  const mcpEnabled = await api('/api/mcp/servers/desktop-smoke?scope=global', {
    method: 'PATCH', body: JSON.stringify({ enabled: true }),
  });
  if (mcpEnabled.status !== 200) throw new Error(`Standalone MCP re-enable returned HTTP ${mcpEnabled.status}: ${await mcpEnabled.text()}`);
  await new Promise((resolve) => provider.close(resolve));

  const deniedShutdown = await fetch(`${origin}/desktop/shutdown`, { method: 'POST', headers: { Origin: origin } });
  if (deniedShutdown.status !== 401) throw new Error(`Unauthenticated supervisor shutdown returned HTTP ${deniedShutdown.status}.`);
  const apiKeyCannotStopRuntime = await fetch(`${origin}/desktop/shutdown`, {
    method: 'POST', headers: { Origin: origin, 'X-Gajae-Supervisor-Key': apiKey },
  });
  if (apiKeyCannotStopRuntime.status !== 401) {
    throw new Error(`Workspace API credential was accepted as a supervisor credential (HTTP ${apiKeyCannotStopRuntime.status}).`);
  }

  const wsOrigin = origin.replace(/^http:/u, 'ws:');
  const deniedStatus = await new Promise((resolve, reject) => {
    const denied = new WebSocket(`${wsOrigin}/ws`, { headers: { origin } });
    let answered = false;
    denied.once('unexpected-response', (_request, response) => {
      answered = true;
      response.resume();
      resolve(response.statusCode);
    });
    denied.once('open', () => reject(new Error('Unauthenticated WebSocket upgrade unexpectedly succeeded.')));
    denied.on('error', (error) => { if (!answered) reject(error); });
  });
  if (deniedStatus !== 401) throw new Error(`Unauthenticated WebSocket upgrade returned HTTP ${deniedStatus}.`);

  const socket = new WebSocket(`${wsOrigin}/ws`, { headers: { origin, cookie } });
  await once(socket, 'open');
  const event = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Authenticated WebSocket did not deliver a protocol event.')), 5000);
    socket.on('message', (frame) => {
      try {
        const message = JSON.parse(String(frame));
        if (message.code === 'UNKNOWN_MESSAGE_TYPE') {
          clearTimeout(timeout);
          resolve(message);
        }
      } catch { /* ignore non-JSON frames */ }
    });
    socket.once('error', (error) => { clearTimeout(timeout); reject(error); });
    socket.send(JSON.stringify({ type: 'unknown' }));
  });
  if (event.code !== 'UNKNOWN_MESSAGE_TYPE') throw new Error('Authenticated WebSocket event contract failed.');
  const socketClosed = once(socket, 'close');
  socket.close();
  await socketClosed;

  const replay = await fetch(`${origin}/desktop/bootstrap?nonce=${encodeURIComponent(nonce)}`, { redirect: 'manual' });
  if (replay.status !== 401) throw new Error(`Bootstrap nonce replay returned HTTP ${replay.status}, expected 401.`);

  // Restart the actual packaged server with fresh launch credentials but the
  // same protected DB, agent directory, sessions and workspace root.
  const previousApiKey = apiKey;
  const previousSupervisorKey = supervisorKey;
  const previousNonce = nonce;
  await stopTree();
  const previousOrigin = origin;
  await startRuntime();
  if (origin === previousOrigin) throw new Error('Standalone runtime reused its previous loopback origin; preference persistence was not tested across an origin change.');
  if (apiKey === previousApiKey || supervisorKey === previousSupervisorKey || nonce === previousNonce) {
    throw new Error('Standalone restart reused a previous launch credential or bootstrap nonce.');
  }
  const restartedHealth = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(5000) });
  if (restartedHealth.status !== 200) throw new Error(`Restarted standalone runtime health returned HTTP ${restartedHealth.status}.`);
  const restartedBootstrap = await fetch(`${origin}/desktop/bootstrap?nonce=${encodeURIComponent(nonce)}`, { redirect: 'manual' });
  if (restartedBootstrap.status !== 303) throw new Error(`Restarted standalone bootstrap returned HTTP ${restartedBootstrap.status}.`);
  cookie = restartedBootstrap.headers.get('set-cookie')?.split(';', 1)[0];
  if (!cookie?.endsWith(`=${apiKey}`)) throw new Error('Restarted standalone runtime did not issue its new API credential.');
  const restartedUiPreferences = await api('/api/desktop/ui-preferences');
  const restartedUiPreferenceBody = restartedUiPreferences.status === 200 ? await restartedUiPreferences.json() : null;
  if (JSON.stringify(restartedUiPreferenceBody?.sessionTabs) !== JSON.stringify({ enabled: true, style: 'browser' })) {
    throw new Error(`Standalone UI preferences did not survive a fresh loopback origin (HTTP ${restartedUiPreferences.status}): ${JSON.stringify(restartedUiPreferenceBody)}`);
  }
  const restartedSchedulesResponse = await api('/api/chat-schedules?after=');
  const restartedSchedules = restartedSchedulesResponse.status === 200 ? await restartedSchedulesResponse.json() : null;
  if (!restartedSchedules?.items?.some((item) => item.id === persistedScheduleId && item.state === 'scheduled')) {
    throw new Error(`Standalone scheduled message did not persist across restart (HTTP ${restartedSchedulesResponse.status}): ${JSON.stringify(restartedSchedules)}`);
  }
  const cancelledSchedule = await api(`/api/chat-schedules/${encodeURIComponent(persistedScheduleId)}/cancel`, { method: 'POST' });
  if (cancelledSchedule.status !== 200) throw new Error(`Standalone scheduled-message cancellation returned HTTP ${cancelledSchedule.status}: ${await cancelledSchedule.text()}`);
  const cancelledScheduleDetail = await api(`/api/chat-schedules/${encodeURIComponent(persistedScheduleId)}`);
  const cancelledScheduleBody = cancelledScheduleDetail.status === 200 ? await cancelledScheduleDetail.json() : null;
  if (cancelledScheduleBody?.state !== 'cancelled' || cancelledScheduleBody?.prompt !== 'PERSIST_THIS_SCHEDULE_EDITED') {
    throw new Error(`Standalone scheduled-message cancellation/edit state was not retained (HTTP ${cancelledScheduleDetail.status}): ${JSON.stringify(cancelledScheduleBody)}`);
  }
  const persistedFile = await api(`/api/projects/${encodeURIComponent(projectId)}/file?filePath=${encodeURIComponent('desktop-smoke.txt')}`);
  const persistedContent = persistedFile.status === 200 ? await persistedFile.json() : null;
  if (persistedContent?.content !== 'standalone file edited\n') throw new Error('Workspace file did not persist across standalone runtime restart.');
  const persistedSkillsResponse = await api('/api/skills');
  const persistedSkills = persistedSkillsResponse.status === 200 ? await persistedSkillsResponse.json() : null;
  if (!persistedSkills?.data?.skills?.some((skill) => skill.name === 'desktop-smoke' && skill.enabled)) {
    throw new Error('Installed skill did not persist across standalone runtime restart.');
  }
  const persistedMcpResponse = await api('/api/mcp/servers?scope=global');
  const persistedMcp = persistedMcpResponse.status === 200 ? await persistedMcpResponse.json() : null;
  const persistedMcpServers = Array.isArray(persistedMcp?.data) ? persistedMcp.data : persistedMcp?.data?.servers;
  if (!persistedMcpServers?.some((server) => server.name === 'desktop-smoke' && server.enabled)) {
    throw new Error(`MCP configuration did not persist across standalone runtime restart: ${JSON.stringify(persistedMcp)}`);
  }
  const persistedSessions = await fs.readdir(path.join(data, 'sessions')).catch(() => []);
  if (persistedSessions.length === 0) throw new Error('GJC session data was not retained across standalone runtime restart.');
  console.log(JSON.stringify({
    payload, pid: child.pid, origin, health: health.status,
    unauthenticatedPage: unauthenticated.status, bootstrap: bootstrap.status,
    authenticatedPage: authenticated.status, bootstrapReplay: replay.status,
    standaloneRemoteOnlyRoutesDenied: true,
    workspaceCreated: projectId, fileCreateSaveReadEdit: true,
    skillInstallTogglePersist: true, skillUsedByAgent: true, mcpConfiguredAndVerified: mcpVerification.data.tools,
    standaloneAgent: 'OFFLINE_STANDALONE_AGENT_OK', mcpToolInvoked: true, agentModelRequests: providerRequests.length,
    targetedAgentCancellation: true, postCancellationAgentRecovery: true,
    runtimeRestartPersistence: true, freshCredentialsAfterRestart: true,
    uiPreferencesPersistedAcrossEphemeralPortRestart: true,
    scheduledMessageExecutedOffline: true, scheduledQueueEditPauseResumeCancelPersisted: true,
    protectedStandaloneData: true,
    unauthenticatedSupervisorShutdown: deniedShutdown.status,
    workspaceKeySupervisorRejection: apiKeyCannotStopRuntime.status,
    unauthenticatedWebSocket: deniedStatus,
    authenticatedWebSocketEvent: event.code,
    databaseCreated: (await fs.stat(path.join(data, 'auth.db'))).isFile(),
  }, null, 2));
} finally {
  clearTimeout(timer);
  await stopTree();
  await fs.rm(data, { recursive: true, force: true });
}
