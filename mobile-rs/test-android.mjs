// Runs the Android unit tests against the real server, started with throwaway data.
// From the repository root: node mobile-rs/test-android.mjs
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const home = await mkdtemp(path.join(tmpdir(), 'android-server-'));

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

// 81 prompts make two pages of 80; the newest one carries an inline image.
async function writeTranscript(workspace) {
  const id = 'android-history';
  const directory = path.join(home, '.gjc', 'agent', 'sessions', '-workspace');
  await mkdir(directory, { recursive: true });
  const timestamp = new Date().toISOString();
  const rows = [{ type: 'session', version: 3, id, cwd: workspace, timestamp }];
  for (let i = 0; i <= 80; i++) {
    const content = [{ type: 'text', text: `Prompt ${i}` }];
    if (i === 80) content.push({ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/1sAAAAASUVORK5CYII=' });
    rows.push({ type: 'message', id: `m${i}`, parentId: i ? `m${i - 1}` : null, timestamp, message: { role: 'user', content } });
  }
  await writeFile(path.join(directory, `${id}.jsonl`), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
}

async function waitForSession(origin, server) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`The server exited with code ${server.exitCode}.`);
    try {
      const response = await fetch(`${origin}/api/projects?sessionsLimit=5`);
      if (response.ok && (await response.json()).some((project) => project.sessions.length > 0)) return;
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('The server did not index the test session in time.');
}

let server;
try {
  const workspace = path.join(home, 'workspace');
  await mkdir(workspace);
  await writeTranscript(workspace);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.js'], {
    cwd: root,
    // An explicit environment, so no real sign-in, data directory or key is inherited.
    env: {
      PATH: process.env.PATH, HOME: home, DATABASE_PATH: path.join(home, 'auth.db'), SERVER_PORT: String(port),
      HOST: '127.0.0.1', GAJAE_NO_AUTH: 'true', TSX_TSCONFIG_PATH: 'server/tsconfig.json',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  await waitForSession(origin, server);
  const gradle = spawn('./gradlew', [':app:testUniversalDebugUnitTest', '-PserverTest', '--rerun', '--no-daemon', '--console=plain'], {
    cwd: path.join(root, 'mobile-rs/src-tauri/gen/android'),
    env: { ...process.env, GAJAE_TEST_ORIGIN: origin, GAJAE_TEST_WORKSPACE: workspace }, stdio: 'inherit',
  });
  const [code] = await once(gradle, 'exit');
  process.exitCode = code ?? 1;
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await Promise.race([once(server, 'exit'), new Promise((resolve) => setTimeout(resolve, 10_000))]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  await rm(home, { recursive: true, force: true });
}
