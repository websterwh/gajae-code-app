import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import express from 'express';

import { asyncHandler } from '@/shared/utils.js';

import { acpToolName } from '../../../shared/acpTools.js';
import { childEnvironment } from '../../shared/child-environment.js';

import { installBinary, pruneManagedBinaries } from './acp-binary.js';
import { AcpClient } from './acp-client.js';
import { createRegistry, registryAgent } from './acp-registry.js';
import { createTerminalLogin, terminalLaunch } from './acp-terminal-auth.js';
import { expandAcpWorkflow, listAcpWorkflows } from './acp-workflows.js';

const MAX_SESSIONS = 8;
const MAX_EVENTS = 2000;
const MAX_EVENT_BYTES = 4 * 1024 * 1024;
const IDLE_TIMEOUT = 60 * 60 * 1000;

// Only server-operator configured commands are executable. Registry and custom entries must be explicitly trusted from web Settings;
// session requests cannot override the saved command.
export function parseAcpAgents(raw) {
  if (!raw) return [];
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.length > 100) throw new Error('Invalid GAJAE_ACP_AGENTS');
  const seen = new Set();
  return entries.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || !/^[\w.-]{1,80}$/.test(entry.id)
      || seen.has(entry.id) || typeof entry.command !== 'string' || !entry.command
      || !Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== 'string')) {
      throw new Error('Invalid ACP agent configuration');
    }
    const mcpServers = entry.mcpServers ?? [];
    if (!Array.isArray(mcpServers) || mcpServers.length > 32 || mcpServers.some((server) => !server || typeof server.name !== 'string' || typeof server.command !== 'string' || !Array.isArray(server.args) || server.args.some((arg) => typeof arg !== 'string') || !Array.isArray(server.env) || server.env.some((item) => !item || typeof item.name !== 'string' || typeof item.value !== 'string'))) throw new Error('Invalid ACP MCP configuration');
    seen.add(entry.id);
    return { id: entry.id, name: typeof entry.name === 'string' ? entry.name : entry.id, command: entry.command, args: entry.args, protocolVersion: entry.protocolVersion === 2 ? 2 : 1, mcpServers };
  });
}

export function createAcpRouter({ agents = [], root = '/workspace', history = null, registryEnabled = false, settingsManaged = false, nativeAntigravity = null, skillRoot, registerWorkspace = () => {}, workspaceId = () => undefined, resolvePermissions = () => ({ mode: 'ask', allowAlways: [] }), grantAlwaysAllow = () => {}, registry = createRegistry(), terminalLogin = createTerminalLogin, createClient = (options) => new AcpClient(options) } = {}) {
  const router = express.Router();
  const sessions = new Map();
  let enabled = settingsManaged ? history?.readSettings().enabled === true : Boolean(registryEnabled || agents.length);
  const supported = settingsManaged ? Boolean(history) : true;
  const registryAvailable = () => enabled && (settingsManaged || registryEnabled);
  const registryAgents = new Map((settingsManaged || registryEnabled) ? (history?.listAgents() ?? []).map((agent) => [agent.id, agent]) : []);
  const available = () => enabled ? [...agents, ...registryAgents.values()] : [];
  let closing = false;
  const installing = new Set();
  let pruning = false;
  const archived = new Map();
  const reconnecting = new Set();
  let loadingArchive;
  let archiveLoaded = false;
  async function loadArchive() {
    if (!history || archiveLoaded) return;
    loadingArchive ??= Promise.resolve(history.list()).then(records => {
      for (const record of records) if (!sessions.has(record.id) && !archived.has(record.id)) archived.set(record.id, { ...record, events: [], busy: false, client: null, permissions: new Map(), info: null, configuration: null });
      archiveLoaded = true;
    }).finally(() => { loadingArchive = null; });
    await loadingArchive;
  }
  const dirty = new Set();
  async function persist(session) {
    if (!history) return;
    dirty.delete(session.id);
    try { await history.save(session); } catch { dirty.add(session.id); console.warn('[ACP] Could not save session history'); }
  }
  async function flush() {
    await Promise.all([...dirty].map(id => {
      const session = sessions.get(id) ?? archived.get(id);
      if (session) return persist(session);
      dirty.delete(id);
    }));
  }
  async function pruneBinaries() {
    if (history?.binariesDirectory && installing.size === 0) {
      pruning = true;
      try { await pruneManagedBinaries(history.binariesDirectory, [...registryAgents.values()].map(agent => agent.command)); }
      catch { console.warn('[ACP] Could not remove unused agent installations'); }
      finally { pruning = false; }
    }
  }

  function append(session, kind, payload) {
    const update = payload?.update;
    if (update?.sessionUpdate === 'session_info_update' && typeof update.title === 'string' && update.title.trim() && !session.customTitle) session.title = update.title.slice(0, 500);
    if (kind === 'user' && !session.title) session.title = String(payload.text || '').slice(0, 100);
    const item = { seq: ++session.seq, timestamp: new Date().toISOString(), kind, payload };
    const bytes = Buffer.byteLength(JSON.stringify(item));
    if (bytes > MAX_EVENT_BYTES) {
      append(session, 'error', { message: 'An oversized ACP event was omitted.' });
      return;
    }
    session.events.push({ item, bytes });
    session.eventBytes += bytes;
    while (session.events.length > MAX_EVENTS || session.eventBytes > MAX_EVENT_BYTES) {
      session.eventBytes -= session.events.shift().bytes;
    }
    session.touched = Date.now();
    if (history && sessions.has(session.id)) dirty.add(session.id);
  }

  function autoPermission(session, request) {
    const policy = resolvePermissions(session.cwd);
    const tool = acpToolName(request.toolCall);
    const allowed = policy.mode === 'bypass' || (tool !== 'agent_tool' && policy.allowAlways?.includes(tool))
      || (policy.mode === 'auto_edits' && ['edit', 'delete', 'move'].includes(tool));
    // A workspace policy must not silently create an agent-global grant.
    return allowed ? request.options?.find(option => option.kind === 'allow_once')?.optionId : undefined;
  }

  function cancelPermissions(session) {
    for (const pending of session.permissions.values()) pending.resolve(undefined);
    session.permissions.clear();
  }

  const disposals = new Set();
  function dispose(session, remove = false) {
    const operation = disposeSession(session, remove);
    disposals.add(operation);
    void operation.finally(() => disposals.delete(operation)).catch(() => {});
    return operation;
  }

  async function disposeSession(session, remove = false) {
    cancelPermissions(session);
    session.login?.stop();
    session.client?.close();
    sessions.delete(session.id);
    if (remove || !session.remoteId) {
      archived.delete(session.id);
      dirty.delete(session.id);
      try { await history?.delete(session.id); } catch { console.warn('[ACP] Could not delete session history'); }
    } else if (history) {
      session.client = null;
      session.busy = false;
      await persist(session);
      const { id, owner, agentId, cwd, remoteId, eventBytes, seq, touched, title, customTitle, hidden, isStarred, projectId } = session;
      archived.set(id, { id, owner, agentId, cwd, remoteId, eventBytes, seq, touched, title, customTitle, hidden, isStarred, projectId, events: [], busy: false, client: null, permissions: new Map(), info: null, configuration: null });
    }
  }

  function reap() {
    for (const session of sessions.values()) {
      if (!session.busy && Date.now() - session.touched > IDLE_TIMEOUT) void dispose(session);
    }
  }

  if (enabled) void pruneBinaries();

  const timer = (supported && (settingsManaged || agents.length || registryEnabled)) ? setInterval(reap, 60_000) : null;
  const flushTimer = history ? setInterval(flush, 1000) : null;
  flushTimer?.unref();
  timer?.unref();

  async function shutdown() {
    closing = true;
    clearInterval(timer);
    clearInterval(flushTimer);
    await flush();
    await Promise.all([...sessions.values()].map(session => dispose(session)));
    await Promise.all([...disposals]);
  }

  async function lookup(req, res, includeArchived = false) {
    if (includeArchived) await loadArchive();
    const session = sessions.get(req.params.id) ?? (includeArchived ? archived.get(req.params.id) : undefined);
    if (!session || session.owner !== String(req.user?.id)) {
      res.status(404).json({ error: 'ACP session not found' });
      return null;
    }
    session.touched = Date.now();
    return session;
  }

  const snapshot = (session, includeLogin = false) => ({
    id: session.id, projectId: session.projectId, agentId: session.agentId, agentName: available().find(agent => agent.id === session.agentId)?.name ?? session.agentId, cwd: session.cwd, title: session.title, hidden: Boolean(session.hidden), isStarred: Boolean(session.isStarred), touched: session.touched,
    busy: session.busy, startedAt: session.runStartedAt, archived: !sessions.has(session.id), remoteId: session.remoteId, info: session.info ? { ...session.info, authMethods: (session.info.authMethods ?? []).map(({ id, name, description, type, args, env }) => ({ id, name, description, type, args, envNames: Array.isArray(env) ? env.map((item) => item.name) : Object.keys(env ?? {}) })) } : null, login: includeLogin && session.login ? session.login.read() : null, configuration: session.configuration, usage: session.usage ?? null,
    permissions: [...session.permissions].map(([id, entry]) => ({ id, request: entry.request })),
  });

  router.get('/native-antigravity', asyncHandler((_req, res) => res.json(nativeAntigravity?.read() ?? { supported: false })));
  router.put('/native-antigravity', asyncHandler((req, res) => {
    if (!nativeAntigravity?.read().supported) return res.status(403).json({ error: 'Native Antigravity ACP requires the updated SDK' });
    if (req.body?.confirmed !== true) return res.status(400).json({ error: 'Confirm trusted Antigravity executable' });
    try { return res.json(nativeAntigravity.save(req.body)); }
    catch { return res.status(400).json({ error: 'Invalid Antigravity ACP settings' }); }
  }));
  router.post('/native-antigravity/test', asyncHandler(async (_req, res) => {
    const state = nativeAntigravity?.read();
    if (!state?.supported) return res.status(403).json({ error: 'Native Antigravity ACP is unavailable' });
    if (state.requiresRestart) return res.status(409).json({ error: 'Restart the app to apply saved settings first' });
    try { return res.json(await nativeAntigravity.test()); }
    catch { return res.status(502).json({ error: 'Antigravity model discovery failed. Check the executable and CLI sign-in.' }); }
  }));

  router.get('/settings', asyncHandler((_req, res) => res.json({ enabled, supported })));
  router.put('/settings', asyncHandler(async (req, res) => {
    if (!settingsManaged || !supported || !history) return res.status(403).json({ error: 'ACP settings unavailable' });
    if (typeof req.body?.enabled !== 'boolean' || (req.body.enabled && req.body.confirmed !== true)) return res.status(400).json({ error: 'Confirm enabling trusted agent execution' });
    if (closing || (!req.body.enabled && (sessions.size || installing.size))) return res.status(409).json({ error: 'Close active ACP sessions and finish installations first' });
    history.saveSettings({ enabled: req.body.enabled });
    enabled = req.body.enabled;
    return res.json({ enabled, supported });
  }));
  router.post('/agents/custom', asyncHandler(async (req, res) => {
    if (!registryAvailable() || !history || req.body?.confirmed !== true) return res.status(403).json({ error: 'Enable ACP and confirm trusted agent execution first' });
    try {
      const [agent] = parseAcpAgents(JSON.stringify([req.body.agent]));
      if (closing || pruning || installing.size > 0 || agents.some((item) => item.id === agent.id) || [...sessions.values()].some((item) => item.agentId === agent.id)) return res.status(409).json({ error: 'Agent is in use or operator-configured' });
      const entry = { ...agent, source: 'custom' };
      const next = new Map(registryAgents);
      next.set(entry.id, entry);
      history.saveAgents([...next.values()]);
      registryAgents.set(entry.id, entry);
      return res.json({ id: entry.id, name: entry.name, source: entry.source });
    } catch { return res.status(400).json({ error: 'Invalid custom agent configuration' }); }
  }));
  router.get('/workflows', asyncHandler((_req, res) => res.json({ workflows: enabled ? listAcpWorkflows() : [] })));
  router.get('/agents', asyncHandler((_req, res) => res.json({ agents: available().map(({ id, name, version, source }) => ({ id, name, version, source })), root, registryEnabled: registryAvailable(), enabled, supported })));
  router.get('/registry', asyncHandler(async (_req, res) => {
    if (!registryAvailable()) return res.status(403).json({ error: 'Registry installation is disabled by the operator' });
    try { return res.json({ agents: await registry.list() }); }
    catch { return res.status(502).json({ error: 'ACP registry unavailable' }); }
  }));
  router.post('/registry/install', asyncHandler(async (req, res) => {
    if (!registryAvailable() || !history) return res.status(403).json({ error: 'Registry installation is disabled by the operator' });
    if (req.body?.confirmed !== true) return res.status(400).json({ error: 'Explicit installation confirmation required' });
    const { id, version, kind } = req.body;
    if (pruning || installing.size > 0) return res.status(409).json({ error: 'Agent installation already running' });
    if (agents.some((agent) => agent.id === id) || [...sessions.values()].some((session) => session.agentId === id)) return res.status(409).json({ error: 'Agent is operator-configured or has an active session' });
    installing.add(id);
    try {
      const entry = (await registry.list()).find((agent) => agent.id === id && agent.version === version);
      if ([...sessions.values()].some((session) => session.agentId === id)) return res.status(409).json({ error: 'Close active sessions first' });
      if (!entry) return res.status(409).json({ error: 'Registry version changed; refresh and review' });
      const choice = entry.choices.find((item) => item.kind === kind);
      if (!choice) return res.status(400).json({ error: 'Unsupported registry distribution' });
      const installed = kind === 'binary' ? await installBinary(entry, choice, history.binariesDirectory) : registryAgent(entry, kind);
      if (closing) throw new Error('Server shutting down');
      const agent = { ...installed, protocolVersion: req.body.protocolVersion === 2 ? 2 : 1 };
      const next = new Map(registryAgents);
      next.set(id, agent);
      history.saveAgents([...next.values()]);
      registryAgents.set(id, agent);
      return res.json({ id: agent.id, name: agent.name, version: agent.version, source: agent.source });
    } catch { return res.status(400).json({ error: 'Agent installation failed or distribution unavailable' }); }
    finally { installing.delete(id); await pruneBinaries(); }
  }));
  router.delete('/registry/:id', asyncHandler(async (req, res) => {
    if (!registryAvailable() || !history) return res.status(403).json({ error: 'Registry installation is disabled' });
    if (pruning || installing.size > 0 || [...sessions.values()].some((session) => session.agentId === req.params.id)) return res.status(409).json({ error: 'Close active sessions first' });
    const next = new Map(registryAgents);
    if (!next.delete(req.params.id)) return res.status(404).json({ error: 'Registry agent not installed' });
    history.saveAgents([...next.values()]);
    registryAgents.delete(req.params.id);
    await pruneBinaries();
    return res.json({ ok: true });
  }));
  router.get('/sessions', asyncHandler(async (req, res) => { await loadArchive(); return res.json({ sessions: [...sessions.values(), ...archived.values()].filter((s) => s.owner === String(req.user?.id)).map((session) => snapshot(session)) }); }));

  router.post('/sessions', asyncHandler((req, res) => createSession(req, res)));
  router.post('/sessions/:id/reconnect', asyncHandler(async (req, res) => {
    const previous = await lookup(req, res, true);
    if (!previous) return;
    if (sessions.has(previous.id)) return res.json(snapshot(previous));
    if (reconnecting.has(previous.id)) return res.status(409).json({ error: 'Agent is reconnecting.' });
    reconnecting.add(previous.id);
    try {
      const record = await history.read(previous.id);
      return await createSession({ user: req.user, body: { agentId: record.agentId, cwd: record.cwd, resumeId: record.remoteId } }, res, record);
    } finally { reconnecting.delete(previous.id); }
  }));

  async function createSession(req, res, restored) {
    if (installing.has(req.body?.agentId)) return res.status(409).json({ error: 'Agent installation in progress' });
    const agent = available().find((entry) => entry.id === req.body?.agentId);
    if (!agent) return res.status(400).json({ error: 'Unknown or disabled ACP agent' });
    if (closing || sessions.size >= MAX_SESSIONS) return res.status(409).json({ error: 'ACP session limit reached or server is shutting down' });
    let cwd;
    try {
      const base = await realpath(root);
      const requested = typeof req.body.cwd === 'string' ? req.body.cwd : base;
      if (!path.isAbsolute(requested)) throw new Error('Absolute path required');
      cwd = await realpath(requested);
      const relative = path.relative(base, cwd);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !(await stat(cwd)).isDirectory()) throw new Error('Outside workspace');
    } catch {
      return res.status(400).json({ error: 'Choose an existing directory inside the ACP workspace' });
    }
    if (closing || !enabled || installing.has(agent.id) || sessions.size >= MAX_SESSIONS) return res.status(409).json({ error: 'ACP session limit reached or server is shutting down' });
    const session = { ...restored, id: restored?.id ?? randomUUID(), owner: String(req.user?.id), agentId: agent.id, cwd, busy: true, runStartedAt: Date.now(), replaying: Boolean(restored), remoteId: null, info: null, configuration: null, events: restored?.events ?? [], eventBytes: restored?.eventBytes ?? 0, seq: restored?.seq ?? 0, permissions: new Map(), touched: Date.now() };
    sessions.set(session.id, session);
    try {
      let supportsTerminalAuth = true;
      try { terminalLaunch(agent, { type: 'terminal' }); } catch { supportsTerminalAuth = false; }
      session.clientOptions = {
        command: agent.command, args: agent.args, cwd, protocolVersion: agent.protocolVersion, mcpServers: agent.mcpServers ?? [], env: childEnvironment(), terminalAuth: supportsTerminalAuth, timeoutMs: agent.source === 'registry' ? 180_000 : 30_000,
        onUpdate: (update) => {
          // session/load replays already saved messages. Keep the original
          // journal instead of appending a second copy on every reconnect.
          if (session.replaying && /^(?:user_message|agent_message|agent_thought|tool_call)/u.test(update?.update?.sessionUpdate ?? '')) return;
          if (update?.update?.sessionUpdate === 'available_commands_update' && Array.isArray(update.update.availableCommands)) {
            session.configuration = { ...session.configuration, availableCommands: update.update.availableCommands };
          }
          if (update?.update?.sessionUpdate === 'usage_update') session.usage = update.update;
          if (update?.update?.sessionUpdate === 'config_option_update' && Array.isArray(update.update.configOptions)) {
            session.configuration = { ...session.configuration, configOptions: update.update.configOptions };
          }
          append(session, 'update', update);
        },
        onPermission: (request) => new Promise((resolve) => {
          const approved = autoPermission(session, request);
          if (approved) { resolve(approved); return; }
          if (session.permissions.size >= 32) { resolve(undefined); return; }
          const id = randomUUID();
          session.permissions.set(id, { request, resolve });
          append(session, 'permission', { id, request });
        }),
      };
      session.client = createClient(session.clientOptions);
      session.info = await session.client.initialize();
      session.agent = agent;
      if (closing) throw new Error('Server shutting down');
      // Authentication may be required before session/new; allow the user
      // to choose an advertised method first.
      if (!session.info.authMethods?.length || restored) {
        const resumeId = req.body?.resumeId;
        if (typeof resumeId === 'string' && resumeId && session.info.agentCapabilities?.loadSession) {
          session.configuration = { ...session.configuration, ...await session.client.loadSession(resumeId, cwd) };
          session.remoteId = resumeId;
        } else if (resumeId) {
          throw new Error('Agent does not support loading sessions');
        } else {
          session.configuration = { ...session.configuration, ...await session.client.newSession(cwd) };
          session.remoteId = session.configuration.sessionId;
        }
      }
      session.replaying = false;
      session.busy = false;
      session.projectId = await registerWorkspace(cwd) ?? session.projectId;
      if (restored) archived.delete(session.id);
      if (session.remoteId) await persist(session);
      return res.status(201).json(snapshot(session));
    } catch (error) {
      if (restored) { session.client?.close(); sessions.delete(session.id); }
      else await dispose(session);
      return res.status(502).json({ error: String(error.message || 'ACP initialization failed') });
    }
  }

  router.get('/sessions/:id', asyncHandler(async (req, res) => {
    const session = await lookup(req, res, true);
    if (!session) return;
    const after = Number(req.query.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) return res.status(400).json({ error: 'Invalid event cursor' });
    const record = !sessions.has(session.id) && history?.read ? await history.read(session.id) : session;
    return res.json({ ...snapshot(session, true), events: record.events.filter(({ item }) => item.seq > after).map(({ item }) => item), firstSeq: record.events[0]?.item.seq ?? record.seq + 1 });
  }));

  router.post('/sessions/:id/start', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    if (session.busy || session.remoteId) return res.status(409).json({ error: 'ACP session already started or busy' });
    const methodId = req.body?.methodId;
    const method = session.info.authMethods?.find((item) => item.id === methodId);
    if (methodId !== undefined && (!method || (method.type && method.type !== 'agent' && method.type !== 'terminal'))) return res.status(400).json({ error: 'Unknown authentication method' });
    if (method?.type === 'terminal') {
      if (req.body.confirmed !== true) return res.status(400).json({ error: 'Confirm terminal login first' });
      try { terminalLaunch(session.agent, method); } catch (error) { return res.status(400).json({ error: error.message }); }
    }
    session.busy = true;
    res.status(202).json({ accepted: true });
    void (async () => {
      try {
        if (method?.type === 'terminal') {
          session.client.close();
          let code = null;
          try {
            session.login = await terminalLogin(session.agent, method, session.cwd);
            if (!sessions.has(session.id) || closing) { session.login.stop(); return; }
            code = await session.login.completed;
          } finally {
            session.login = null;
            if (sessions.has(session.id) && !closing) {
              session.client = createClient(session.clientOptions);
              session.info = await session.client.initialize();
            }
          }
          if (!sessions.has(session.id) || closing) return;
          if (code !== 0) throw new Error('Terminal login cancelled or failed');
        } else if (methodId !== undefined) await session.client.authenticate(methodId);
        const resumeId = req.body?.resumeId;
        if (typeof resumeId === 'string' && resumeId && session.info.agentCapabilities?.loadSession) {
          session.configuration = { ...session.configuration, ...await session.client.loadSession(resumeId, session.cwd) };
          session.remoteId = resumeId;
        } else if (resumeId) {
          throw new Error('Agent does not support loading sessions');
        } else {
          session.configuration = { ...session.configuration, ...await session.client.newSession(session.cwd) };
          session.remoteId = session.configuration.sessionId;
        }
      } catch (error) {
        append(session, 'error', { message: String(error.message || 'ACP authentication or session start failed') });
      } finally {
        session.busy = false;
        if (sessions.has(session.id) && session.remoteId) await persist(session);
      }
    })();
  }));

  router.post('/sessions/:id/login/input', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    if (!session.login) return res.status(409).json({ error: 'No terminal login running' });
    try { session.login.write(req.body?.text); return res.json({ ok: true }); }
    catch { return res.status(400).json({ error: 'Invalid terminal input' }); }
  }));

  router.post('/sessions/:id/model', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    if (session.busy || !session.remoteId) return res.status(409).json({ error: 'ACP session not ready' });
    const modelId = req.body?.modelId;
    if (session.info?.protocolVersion === 2 || typeof modelId !== 'string' || !session.configuration?.models?.availableModels?.some((model) => model.modelId === modelId)) return res.status(400).json({ error: 'Unknown ACP model' });
    session.busy = true;
    try {
      await session.client.setModel(session.remoteId, modelId);
      session.configuration.models.currentModelId = modelId;
      return res.json({ ok: true });
    } catch (error) {
      return res.status(502).json({ error: String(error.message || 'ACP model selection failed') });
    } finally { session.busy = false; }
  }));

  router.post('/sessions/:id/config', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    if (session.busy || !session.remoteId) return res.status(409).json({ error: 'ACP session not ready' });
    const { configId, value } = req.body ?? {};
    if (typeof configId !== 'string' || typeof value !== 'string' || !session.configuration?.configOptions?.some((option) => (option.id ?? option.configId) === configId)) {
      return res.status(400).json({ error: 'Unknown ACP configuration option' });
    }
    session.busy = true;
    try {
      const result = await session.client.setConfigOption(session.remoteId, configId, value);
      session.configuration = { ...session.configuration, configOptions: result.configOptions };
      return res.json(snapshot(session));
    } catch (error) {
      return res.status(502).json({ error: String(error.message || 'ACP configuration failed') });
    } finally {
      session.busy = false;
    }
  }));

  router.post('/sessions/:id/prompt', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    if (session.busy || !session.remoteId) return res.status(409).json({ error: 'ACP session not ready' });
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim() || text.length > 200_000) return res.status(400).json({ error: 'Invalid prompt' });
    session.busy = true;
    session.runStartedAt = Date.now();
    let outgoing = text;
    const workflow = req.body?.workflow;
    if (workflow !== undefined) {
      try { outgoing = await expandAcpWorkflow(workflow, text, skillRoot, session.configuration?.availableCommands); }
      catch (error) { session.busy = false; return res.status(400).json({ error: error.message }); }
      if (!sessions.has(session.id) || closing) { session.busy = false; return res.status(409).json({ error: 'Session closed' }); }
    }
    if (session.info?.protocolVersion !== 2) append(session, 'user', { text: workflow ? '/' + workflow + ' ' + text : text });
    res.status(202).json({ accepted: true });
    void (async () => {
      try {
        const result = await session.client.prompt(session.remoteId, outgoing);
        append(session, 'complete', result);
      } catch (error) {
        append(session, 'error', { message: String(error.message || 'ACP prompt failed') });
      } finally {
        cancelPermissions(session);
        session.busy = false;
        if (sessions.has(session.id) && session.remoteId) await persist(session);
      }
    })();
  }));

  router.get('/sessions/:id/export', asyncHandler(async (req, res) => {
    const session = await lookup(req, res, true);
    if (!session) return;
    const record = sessions.has(session.id) ? session : await history.read(session.id);
    const text = record.events.map(({ item }) => {
      const update = item.payload?.update;
      const content = update?.content;
      const value = item.payload?.text ?? (typeof content?.text === 'string' ? content.text : Array.isArray(content) ? content.map(part => part.text ?? '').join('') : '');
      return value ? `## ${update?.sessionUpdate ?? item.kind}\n\n${value}\n` : '';
    }).filter(Boolean).join('\n');
    return res.type('text/markdown').attachment('conversation.md').send(text);
  }));
  router.post('/sessions/:id/regenerate-title', asyncHandler(async (req, res) => {
    const session = await lookup(req, res, true);
    if (!session) return;
    const record = sessions.has(session.id) ? session : await history.read(session.id);
    const first = record.events.find(({ item }) => item.kind === 'user');
    session.title = String(first?.item.payload?.text || session.agentId).slice(0, 100);
    session.customTitle = false;
    await persistMetadata(session);
    return res.json({ ok: true });
  }));

  router.put('/sessions/:id', asyncHandler(async (req, res) => {
    const session = await lookup(req, res, true);
    if (!session) return;
    const title = req.body?.summary;
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 500) return res.status(400).json({ error: 'Enter a title between 1 and 500 characters.' });
    session.title = title.trim(); session.customTitle = true;
    await persistMetadata(session);
    return res.json({ ok: true });
  }));
  for (const operation of ['hide', 'restore', 'toggle-star']) router.post('/sessions/:id/' + operation, asyncHandler(async (req, res) => {
    const session = await lookup(req, res, true);
    if (!session) return;
    if (operation === 'hide' && session.busy) return res.status(409).json({ error: 'Stop the session before archiving it.' });
    if (operation === 'toggle-star') session.isStarred = !session.isStarred;
    else session.hidden = operation === 'hide';
    await persistMetadata(session);
    return res.json({ ok: true });
  }));
  async function persistMetadata(session) {
    // An unloaded history summary must never overwrite its saved journal.
    if (!sessions.has(session.id) && history) {
      const record = await history.read(session.id);
      await history.save({ ...record, title: session.title, customTitle: session.customTitle, hidden: session.hidden, isStarred: session.isStarred, projectId: session.projectId });
    } else await persist(session);
  }

  router.post('/sessions/:id/apply-permissions', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    for (const [id, pending] of session.permissions) {
      const option = autoPermission(session, pending.request);
      if (option) { session.permissions.delete(id); pending.resolve(option); }
    }
    return res.json({ ok: true });
  }));

  router.post('/sessions/:id/permission', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    const pending = session.permissions.get(req.body?.id);
    if (!pending) return res.status(404).json({ error: 'Permission request expired' });
    const option = req.body?.optionId;
    if (option !== null && !pending.request.options?.some((entry) => entry.optionId === option)) return res.status(400).json({ error: 'Invalid permission option' });
    if (req.body?.always === true && pending.request.options?.some(entry => entry.optionId === option && ['allow_once', 'allow_always'].includes(entry.kind))) {
      const tool = acpToolName(pending.request.toolCall);
      if (tool !== 'agent_tool') grantAlwaysAllow(session.cwd, tool);
    }
    session.permissions.delete(req.body.id);
    pending.resolve(option ?? undefined);
    return res.json({ ok: true });
  }));

  router.post('/sessions/:id/cancel', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    if (session.login) {
      session.login.stop();
    } else if (session.busy && !session.remoteId) {
      await dispose(session);
    } else if (session.busy) {
      try {
        session.client.cancel(session.remoteId);
      } catch {
        await dispose(session);
      }
      cancelPermissions(session);
    }
    return res.json({ ok: true });
  }));

  router.post('/sessions/:id/archive', asyncHandler(async (req, res) => {
    const session = await lookup(req, res);
    if (!session) return;
    if (!history || !session.remoteId || session.busy) return res.status(409).json({ error: 'Only idle saved sessions can be archived' });
    await dispose(session);
    return res.json({ ok: true });
  }));

  router.delete('/sessions/:id', asyncHandler(async (req, res) => {
    const session = await lookup(req, res, true);
    if (!session) return;
    await dispose(session, true);
    return res.json({ ok: true });
  }));

  return { router, shutdown, listSessions: async (owner) => {
    await loadArchive();
    const owned = [...sessions.values(), ...archived.values()].filter(session => session.owner === owner);
    for (const session of owned) if (!session.projectId) {
      const existing = workspaceId(session.cwd.split('/.gjc-worktrees/')[0]);
      if (existing) { session.projectId = existing; await persistMetadata(session); }
    }
    return owned.map(session => snapshot(session));
  } };
}
