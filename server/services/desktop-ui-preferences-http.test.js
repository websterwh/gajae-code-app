import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import { createGjcAppFactory } from '../app-factory.js';

const dependencies = (desktopUiPreferencesStore) => ({
  authority: {}, orchestrator: { deps: {} }, gitService: {}, projection: { publish() {} },
  terminalNotificationAdapter: undefined, authenticateWebSocket: () => false,
  authenticateGjcRoute: (_request, _response, next) => next(),
  validateApiKey: (_request, _response, next) => next(), chat: {}, shell: {},
  desktopUiPreferencesStore,
});

test('desktop UI preferences require the native cookie and exact origin and persist only validated values', async (t) => {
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

  const stored = new Map();
  const store = { get: (key) => stored.get(key) ?? null, set: (key, value) => stored.set(key, value) };
  const factory = createGjcAppFactory(dependencies(store));
  factory.server.listen(0, '127.0.0.1');
  await once(factory.server, 'listening');
  t.after(async () => { factory.wss.close(); await new Promise((resolve) => factory.server.close(resolve)); });

  const origin = `http://127.0.0.1:${factory.server.address().port}`;
  const headers = { Cookie: `gajae_desktop_api_key=${'a'.repeat(64)}`, Origin: origin };
  const url = `${origin}/api/desktop/ui-preferences`;
  const get = (extraHeaders = {}) => fetch(url, { headers: { ...headers, ...extraHeaders } });
  const put = (body, extraHeaders = {}) => fetch(url, {
    method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json', ...extraHeaders }, body: JSON.stringify(body),
  });

  assert.equal((await fetch(url)).status, 401);
  assert.equal((await get({ Origin: 'https://foreign.test' })).status, 403);

  const initial = await get();
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await initial.json(), { sessionTabs: null });

  assert.equal((await put({ sessionTabs: { enabled: true, style: 'unsupported' } })).status, 400);
  assert.equal((await put({ sessionTabs: { enabled: 'yes', style: 'browser' } })).status, 400);
  assert.equal(stored.size, 0, 'invalid values never reach persistent storage');

  const saved = await put({ sessionTabs: { enabled: true, style: 'browser' } });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { sessionTabs: { enabled: true, style: 'browser' } });
  assert.equal(stored.get('desktop-ui-preferences-v1'), JSON.stringify({ enabled: true, style: 'browser' }));
  assert.deepEqual(await (await get()).json(), { sessionTabs: { enabled: true, style: 'browser' } });
});

test('a normal self-hosted server does not expose local desktop UI preferences', async (t) => {
  const previous = process.env.GJC_DESKTOP;
  delete process.env.GJC_DESKTOP;
  t.after(() => { if (previous !== undefined) process.env.GJC_DESKTOP = previous; });
  const factory = createGjcAppFactory(dependencies({ get: () => null, set() {} }));
  factory.server.listen(0, '127.0.0.1');
  await once(factory.server, 'listening');
  t.after(async () => { factory.wss.close(); await new Promise((resolve) => factory.server.close(resolve)); });
  const origin = `http://127.0.0.1:${factory.server.address().port}`;
  const response = await fetch(`${origin}/api/desktop/ui-preferences`, { headers: { Origin: origin } });
  assert.equal(response.status, 404);
});
