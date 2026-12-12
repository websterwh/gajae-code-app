// Opt-in: requires a built Rust session_probe, companion and unlocked OS vault.
// All identity, transport and filesystem state is disposable and loopback-only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, toNamespacedPath } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import express from 'express';
import { WebSocketServer } from 'ws';

import { closeConnection } from '@/modules/database/index.js';
import { createOidcRouter, createSession, mergeOidcConfig, readSession, SESSION_COOKIE, writeOidcConfig } from '@/modules/oidc/index.js';

import { createAutomationAuth } from './automation-auth.js';
import { createAutomationRouter } from './automation.routes.js';
import { automationService } from './automation.service.js';
import { NATIVE_ACCESS_LIFETIME_MS, RemoteComputerDeviceRegistry } from './remote-computer-devices.js';
import { RemoteComputerHub } from './remote-computer-hub.js';

test('OS vault restart, native renewal, scoped dispatch and owner revocation', { timeout: 60_000 }, async t => {
  const key = randomUUID();
  const root = join(tmpdir(), 'gajae-session-' + key);
  await mkdir(root, { mode: 0o700 });
  const original = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(root, 'test.sqlite');
  const issuer = 'https://id.example.test';
  writeOidcConfig(mergeOidcConfig({ enabled: true, issuer, clientId: 'fixture', clientSecret: 'fixture', allowLocal: false }));
  const login = (sub: string) => SESSION_COOKIE + '=' + createSession({ sub, email: sub + '@example.test', idToken: 'fixture' }).token;
  const owner = login('owner');
  const other = login('other');
  let elapsed = 0;
  const registry = new RemoteComputerDeviceRegistry(undefined, () => Date.now() + elapsed);
  const hub = new RemoteComputerHub(registry);
  const service = automationService;
  Object.assign(service, { remoteDevices: registry, remoteComputerHub: hub,
    startBridge: async () => undefined, computerUseStatus: () => ({ enabled: true }) });
  const app = express();
  let loseResponse = false;
  let restored = '';
  app.use(express.json());
  app.use((req, res, next) => {
    if (req.path.endsWith('/renew') && loseResponse) {
      loseResponse = false;
      res.json = () => { res.destroy(); return res; };
    }
    res.on('finish', () => {
      if (res.statusCode === 303) restored = String(res.getHeader('set-cookie')).split(';')[0]!;
    });
    next();
  });
  app.use('/api/auth/oidc', createOidcRouter());
  app.use('/api/automation', createAutomationAuth({ registry, isDesktop: () => false, noAuth: () => false }).middleware,
    createAutomationRouter(service));
  const server = createServer(app);
  const sockets = new WebSocketServer({ server, path: '/remote' });
  sockets.on('connection', socket => hub.handle(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const launch = (action: string) => spawn('desktop-rs/src-tauri/target/debug/examples/session_probe',
    [action, String(address.port), key], { timeout: 15_000 });
  const run = async (action: string, expected = 0) => {
    const child = launch(action);
    let data = '';
    child.stdout.on('data', chunk => { data += String(chunk); });
    assert.equal((await once(child, 'close'))[0], expected, action);
    return data;
  };
  const children = new Set<ReturnType<typeof spawn>>();
  t.after(async () => {
    for (const child of children) child.kill();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.closeAllConnections();
    server.close();
    closeConnection();
    if (original === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = original;
    try { await run('clean'); } finally { await rm(root, { recursive: true, force: true }); }
  });
  for (const name of ['first', 'second']) await mkdir(join(root, name));
  const approve = async (action: 'enroll' | 'sign-in') => {
    const enrollment = launch(action);
    children.add(enrollment);
    const done = once(enrollment, 'close');
    const authorize = new URL(String((await once(enrollment.stdout, 'data'))[0]).trim(), origin);
    assert.equal(authorize.origin, origin);
    const form = await (await fetch(authorize, { headers: { cookie: owner } })).text();
    if (action === 'sign-in') assert.match(form, /does not enable remote control/u);
    else assert.match(form, /Authorize this computer/u);
    const csrf = form.match(/name="csrf" value="([^"]+)"/u)?.[1];
    assert.ok(csrf);
    const approval = await fetch(origin + authorize.pathname, { method: 'POST', headers: { origin, cookie: owner },
      body: new URLSearchParams({ id: authorize.searchParams.get('id')!, csrf }) });
    assert.equal(approval.status, 200);
    assert.equal((await done)[0], 0);
  };
  await approve('sign-in');
  assert.equal(readSession(restored)?.sub, 'owner');
  assert.equal(readSession(restored)?.desktopDeviceId, undefined);
  assert.equal(readSession(restored)?.idToken, undefined);
  assert.deepEqual(registry.list(), []);
  assert.equal((await fetch(origin + '/api/auth/oidc/logout', { method: 'POST', headers: { cookie: restored } })).status, 200);
  assert.equal(readSession(restored), null);
  assert.ok(readSession(owner));
  await approve('enroll');
  const id = registry.selectedDeviceId()!;
  assert.ok(registry.isOidcOwner(id, { issuer, sub: 'owner' }));
  await run('restore');
  assert.equal(readSession(restored)?.desktopDeviceId, id);
  const logout = await fetch(origin + '/api/auth/oidc/logout', { method: 'POST', headers: { cookie: restored } });
  assert.equal(logout.status, 200);
  assert.equal(readSession(restored), null);
  assert.ok(readSession(owner), 'signing out one workspace preserves the independent owner login');
  const target = origin + '/api/automation/remote-computers/' + id;
  const remove = (cookie: string) => fetch(target, { method: 'DELETE', headers: { cookie } });
  assert.equal((await remove(other)).status, 403);
  const prepare = async () => JSON.parse(await run('prepare')) as { state: string; folders: string[] };
  const before = await prepare();
  const verify = (credential: string) => fetch(origin + '/api/automation/probe', {
    headers: { 'x-gajae-device-id': id, 'x-gajae-device-credential': credential },
  });
  app.get('/api/automation/probe', (_request, response) => response.sendStatus(204));
  const prior = JSON.parse(await readFile(before.state, 'utf8')) as { credential: string };
  assert.ok(registry.verifyLiveCredential(id, prior.credential));
  assert.equal((await verify(prior.credential)).status, 204);
  loseResponse = true;
  await run('rotate', 1);
  assert.ok(!registry.verifyLiveCredential(id, prior.credential));
  assert.equal((await verify(prior.credential)).status, 401);
  elapsed += NATIVE_ACCESS_LIFETIME_MS + 1000;
  const { state, folders } = await prepare();
  const current = JSON.parse(await readFile(state, 'utf8')) as { credential: string };
  assert.ok(registry.verifyLiveCredential(id, current.credential), 'recovery must return a live access bearer');
  assert.deepEqual(folders, await Promise.all(['first', 'second'].map(name => realpath(join(root, name)).then(toNamespacedPath))));
  const agent = spawn('companion-rs/target/debug/agent-desktop-companion', [
    '--server=ws://127.0.0.1:' + address.port + '/remote', '--state=' + state, '--no-auto-update',
    '--executable=' + join(root, 'no-desktop-driver'), ...folders.map(folder => '--folder=' + folder),
  ]);
  children.add(agent);
  const ready = async () => {
    for (let n = 0; n < 100; n++) {
      if (hub.isConnected(id) && hub.readiness(id)?.safeTools.includes('local_read_file')) return;
      await delay(100);
    }
    assert.fail('Companion did not connect');
  };
  await ready();
  const path = join(folders[0]!, 'file.txt');
  const session = 'run-test';
  const read = (file: string) => service.callComputer(session, 'local_read_file', { path: file }, undefined, id);
  const principal = { issuer, expiresAt: Date.now() + 60_000, deviceId: id };
  service.rememberComputerSessionOwner(session, { ...principal, sub: 'other' });
  await assert.rejects(read(path), /Pocket ID/u);
  service.rememberComputerSessionOwner(session, { ...principal, sub: 'owner' });
  await Promise.all(folders.map(folder => service.callComputer(session, 'local_write_file',
    { path: join(folder, 'file.txt'), content: 'scoped text' }, undefined, id)));
  assert.match(JSON.stringify(await read(path)), /scoped text/u);
  assert.match(JSON.stringify(await service.callComputer(session, 'local_list_files', { path: folders[0] }, undefined, id)), /file.txt/u);
  assert.match(JSON.stringify(await service.callComputer(session, 'local_search', { path: folders[1], pattern: 'scoped' }, undefined, id)), /file.txt/u);
  await assert.rejects(read(folders[0] + '/../settings.json'));
  // Junctions do not require Windows developer mode or symlink privileges.
  await symlink(root, join(folders[0]!, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(read(join(folders[0]!, 'outside', 'settings.json')));
  await assert.rejects(service.callComputer(session, 'local_exec', { command: 'echo denied' }, undefined, id), /not available/u);
  const abort = new AbortController();
  const pending = service.callComputer(session, 'local_read_file', { path }, abort.signal, id);
  abort.abort();
  await assert.rejects(pending, /cancel/u);
  for (const socket of sockets.clients) socket.terminate();
  await delay(250);
  await ready();
  assert.match(JSON.stringify(await read(path)), /scoped text/u);
  await run('restore');
  assert.equal((await remove(owner)).status, 204);
  assert.equal(hub.isConnected(id), false);
  assert.equal(readSession(restored), null);
  await assert.rejects(read(path));
  await run('restore', 1);
  assert.equal((await verify(current.credential)).status, 401);
  await run('rotate', 1);
  await run('prepare', 1);
});
