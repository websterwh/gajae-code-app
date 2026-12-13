import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import { createGjcAppFactory } from '../app-factory.js';

test('standalone shutdown accepts only the private native supervisor and dispatches after the response', async (t) => {
  const names = ['GJC_DESKTOP', 'GJC_DESKTOP_API_KEY', 'GJC_DESKTOP_SUPERVISOR_KEY', 'GJC_DESKTOP_BOOTSTRAP_NONCE'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.GJC_DESKTOP = '1';
  process.env.GJC_DESKTOP_API_KEY = 'a'.repeat(64);
  process.env.GJC_DESKTOP_SUPERVISOR_KEY = 'c'.repeat(64);
  process.env.GJC_DESKTOP_BOOTSTRAP_NONCE = 'b'.repeat(64);
  t.after(() => {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });

  let shutdowns = 0;
  const factory = createGjcAppFactory({
    authority: {}, orchestrator: { deps: {} }, gitService: {}, projection: { publish() {} },
    terminalNotificationAdapter: undefined, authenticateWebSocket: () => false,
    authenticateGjcRoute: (_request, _response, next) => next(),
    validateApiKey: (_request, _response, next) => next(), chat: {}, shell: {},
  });
  factory.app.locals.desktopShutdown = () => { shutdowns += 1; };
  factory.server.listen(0, '127.0.0.1');
  await once(factory.server, 'listening');
  t.after(async () => {
    factory.wss.close();
    await new Promise((resolve) => factory.server.close(resolve));
  });

  const origin = `http://127.0.0.1:${factory.server.address().port}`;
  const endpoint = `${origin}/desktop/shutdown`;
  const headers = { Origin: origin, 'X-Gajae-Supervisor-Key': 'c'.repeat(64) };
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { ...headers, Origin: 'https://foreign.test' } })).status, 403);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { ...headers, 'X-Gajae-Supervisor-Key': 'wrong' } })).status, 401);
  assert.equal(shutdowns, 0);

  const accepted = await fetch(endpoint, { method: 'POST', headers });
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { ok: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shutdowns, 1);
});

test('ordinary web deployments do not expose the desktop shutdown endpoint', async (t) => {
  const previous = process.env.GJC_DESKTOP;
  delete process.env.GJC_DESKTOP;
  t.after(() => { if (previous !== undefined) process.env.GJC_DESKTOP = previous; });
  const factory = createGjcAppFactory({
    authority: {}, orchestrator: { deps: {} }, gitService: {}, projection: { publish() {} },
    terminalNotificationAdapter: undefined, authenticateWebSocket: () => false,
    authenticateGjcRoute: (_request, _response, next) => next(),
    validateApiKey: (_request, _response, next) => next(), chat: {}, shell: {},
  });
  factory.server.listen(0, '127.0.0.1');
  await once(factory.server, 'listening');
  t.after(async () => {
    factory.wss.close();
    await new Promise((resolve) => factory.server.close(resolve));
  });
  const origin = `http://127.0.0.1:${factory.server.address().port}`;
  const response = await fetch(`${origin}/desktop/shutdown`, {
    method: 'POST',
    headers: { Origin: origin, 'X-Gajae-Supervisor-Key': 'c'.repeat(64) },
  });
  assert.equal(response.status, 404);
});
