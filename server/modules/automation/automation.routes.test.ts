import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express, { type Router } from 'express';

import { closeConnection } from '@/modules/database/index.js';
import { createSession, mergeOidcConfig, revokeAllSessions, SESSION_COOKIE, writeOidcConfig } from '@/modules/oidc/index.js';

import type { AutomationService } from './automation.service.js';
import { createAutomationRouter, createBrowserAutomationRouter } from './automation.routes.js';
import { BrowserBackendStore } from './browser-backend.js';
import { RemoteComputerDeviceRegistry } from './remote-computer-devices.js';

type RecordedCall = { method: string; sessionId?: string; payload?: unknown };

function fakeService(calls: RecordedCall[]): AutomationService {
  const grants: Array<Record<string, unknown>> = [];
  const stored = new Map<string, string>();
  return {
    browserBackend: new BrowserBackendStore({
      get: (key) => stored.get(key) ?? null,
      set: (key, value) => { stored.set(key, value); calls.push({ method: 'browserBackend.set', payload: value }); },
    }),
    status: async () => ({ supported: true, browser: { state: 'ready' } }),
    egoReadiness: () => ({
      backend: 'ego', platform: 'darwin', supportedPlatform: true, checked: true,
      ready: false, status: 'unknown', checks: {}, issues: [], issueCodes: [],
      warnings: ['ego_not_connected'], versions: { cli: 'unknown', app: 'unknown', skill: 'unknown' },
      versionMatrix: { app: { supported: [] }, cli: { supported: [] }, skill: { supported: [] } },
      cli: { state: 'unknown' }, app: { state: 'unknown' }, skill: { state: 'unknown' },
    }),
    testEgoConnection: async () => { calls.push({ method: 'ego.test' }); return { ok: true, status: 'connected', cliVersion: '0.5.0.32' }; },
    egoActivity: {
      get: () => stored.get('automation.egoActivity.v1') === '1',
      set: (value: unknown) => {
        if (typeof value !== 'boolean') throw new Error('Ego browser activity must be true or false.');
        stored.set('automation.egoActivity.v1', value ? '1' : '0');
        calls.push({ method: 'egoActivity.set', payload: value });
        return value;
      },
      frames: () => stored.get('automation.egoActivityFrame.v1') === '1',
      setFrames: (value: unknown) => {
        if (typeof value !== 'boolean') throw new Error('Ego browser frames must be true or false.');
        stored.set('automation.egoActivityFrame.v1', value ? '1' : '0');
        calls.push({ method: 'egoActivity.setFrames', payload: value });
        return value;
      },
    },
    egoActivitySnapshot: async (sessionId?: string) => {
      calls.push({ method: 'egoActivity.snapshot', ...(sessionId ? { sessionId } : {}) });
      return {
        configured: true, enabled: true, framesConfigured: true, frames: true, supported: true, backend: 'ego',
        spaces: [{ id: 3, name: 'check the dashboard', pages: [{ label: 'p1', url: 'https://example.com', title: 'Example', active: true }] }],
      };
    },
    egoActivityFrame: async (sessionId: string, spaceId: number, label: string) => {
      calls.push({ method: 'egoActivity.frame', sessionId, payload: `${spaceId}:${label}` });
      return label === 'p1'
        ? { jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 640, height: 350 }
        : undefined;
    },
    openBrowser: async (sessionId: string, payload: unknown) => {
      calls.push({ method: 'open', sessionId, payload });
      return { sessionId, activeTabId: 'tab-1', tabs: [] };
    },
    commandBrowser: async (sessionId: string, payload: unknown) => {
      calls.push({ method: 'command', sessionId, payload });
      return { ok: true };
    },
    stopSession: async (sessionId: string) => {
      calls.push({ method: 'close', sessionId });
      return { closed: true };
    },
    callComputer: async (sessionId: string, tool: string, payload: unknown) => {
      calls.push({ method: `computer:${tool}`, sessionId, payload });
      return { content: [{ type: 'text', text: 'fake CUA result' }] };
    },
    grant: (grant: Record<string, unknown>) => {
      grants.push(grant);
      calls.push({ method: 'grant', payload: grant });
    },
    grants: {
      list: () => grants,
      revoke: (filter: Record<string, unknown>) => {
        calls.push({ method: 'revoke', payload: filter });
        grants.length = 0;
      },
    },
    computerUseStatus: () => ({ enabled: stored.get('computerUse') === '1', usable: true }),
    setComputerUseEnabled: (value: boolean) => { stored.set('computerUse', value ? '1' : '0'); calls.push({ method: 'computerUse.set', payload: value }); return value; },
    startBridge: async () => { calls.push({ method: 'startBridge' }); },
    remoteDevices: {
      list: () => [],
      needsOidcOwner: () => false,
      isOidcOwner: () => false,
      selectedDeviceId: () => undefined,
      issuePairing: () => ({ token: 'fake-token', expiresAt: Date.now() + 1000 }),
      select: () => { calls.push({ method: 'remoteDevices.select' }); },
      update: () => { calls.push({ method: 'remoteDevices.update' }); },
      revoke: (id: string) => { calls.push({ method: 'remoteDevices.revoke', payload: id }); },
    },
    remoteComputerHub: (() => {
      const events = new EventEmitter();
      return {
        isConnected: () => false,
        disconnect: (id: string) => { calls.push({ method: 'remoteComputerHub.disconnect', payload: id }); },
        notifyApproved: () => { events.emit('changed'); },
        notifyDevicesChanged: () => { events.emit('changed'); },
        events,
      };
    })(),
  } as unknown as AutomationService;
}

async function serve(router: Router) {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Automation route test server did not bind.');
  return {
    request: (path: string, options?: RequestInit) => fetch(`http://127.0.0.1:${address.port}${path}`, options),
    close: async () => {
      // closeAllConnections() first: a long-lived SSE response (the
      // remote-computers/events stream) otherwise keeps server.close()
      // waiting indefinitely for a connection that is never going to end
      // on its own within this test.
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}

test('standalone mode rejects remote companion enrollment and administration at the API boundary', async (t) => {
  const previous = process.env.GJC_DESKTOP;
  process.env.GJC_DESKTOP = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.GJC_DESKTOP;
    else process.env.GJC_DESKTOP = previous;
  });
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  t.after(() => server.close());

  const requests: Array<[string, RequestInit]> = [
    ['/remote-computers', { method: 'GET' }],
    ['/remote-computers/pairings', { method: 'POST' }],
    ['/remote-computers/enroll', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
    ['/remote-computers/selected', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
    ['/remote-computers/device-1', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"enabled":true}' }],
    ['/remote-computers/device-1', { method: 'DELETE' }],
    ['/remote-computers/events', { method: 'GET' }],
  ];
  for (const [route, options] of requests) {
    const response = await server.request(route, options);
    assert.equal(response.status, 403, `${options.method} ${route} must be remote-only`);
    const body = await response.json() as { error?: { code?: string } };
    assert.equal(body.error?.code, 'REMOTE_MODE_REQUIRED');
  }
  assert.deepEqual(calls, [], 'blocked requests must not issue pairings, select devices, or mutate registrations');
});

test('native enrollment requires an active OIDC session and preserves server revocation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-desktop-enrollment-'));
  const previousDb = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  t.after(async () => {
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    await rm(directory, { recursive: true, force: true });
  });
  writeOidcConfig(mergeOidcConfig({
    enabled: true, issuer: 'https://id.example.test', clientId: 'fixture', clientSecret: 'fixture', allowLocal: true,
  }));
  const owner = createSession({ sub: 'owner', email: 'owner@example.test', idToken: 'oidc-fixture' });
  const other = createSession({ sub: 'other', email: 'owner@example.test', idToken: 'oidc-fixture' });
  const local = createSession({ sub: 'local:owner', email: 'owner@example.test' });
  const registry = new RemoteComputerDeviceRegistry();
  const service = fakeService([]);
  const server = await serve(createAutomationRouter(Object.assign(service, { remoteDevices: registry })));
  try {
    const deviceId = randomUUID();
    const credential = randomBytes(32).toString('base64url');
    const enroll = (token?: string, extraHeaders: Record<string, string> = {}) => server.request('/remote-computers/enroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gajae-Desktop-Enrollment': '1',
        'X-Gajae-Device-Credential': credential,
        ...(token ? { Cookie: `${SESSION_COOKIE}=${token}` } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify({ deviceId, name: 'Laptop', os: 'darwin' }),
    });
    assert.equal((await enroll()).status, 401);
    assert.equal((await enroll(local.token)).status, 401);
    assert.equal((await enroll(owner.token, { Origin: 'https://app.example.test' })).status, 403);
    assert.equal((await enroll(owner.token, { 'Sec-Fetch-Site': 'same-origin' })).status, 403);
    assert.equal((await enroll(owner.token, { 'X-Gajae-Device-Credential': 'invalid' })).status, 400);
    assert.deepEqual(registry.list(), []);

    const enrolled = await enroll(owner.token);
    assert.equal(enrolled.status, 201);
    assert.equal(enrolled.headers.get('cache-control'), 'no-store');
    const body = await enrolled.json() as { device: { id: string; enabled: boolean; enrollmentOwner?: string; credentialHash?: string } };
    assert.equal(body.device.id, deviceId);
    assert.equal(body.device.enabled, true);
    assert.equal(body.device.enrollmentOwner, undefined);
    assert.equal(body.device.credentialHash, undefined);
    assert.equal(JSON.stringify(body).includes(credential), false);
    assert.equal(registry.verifyLiveCredential(deviceId, credential), true);
    assert.equal(registry.selectedDeviceId(), deviceId, 'first signed-in desktop is selected automatically');
    // Owning this computer is stronger than the app's trusted-LAN bypass.
    // A second signed-in person and a passwordless LAN client may use Gajae
    // itself, but they cannot act on the enrolled desktop or revoke its grant.
    const attemptComputer = (token?: string) => server.request('/computer/qa-session/call', {
      ...json({ tool: 'desktop_list_apps', arguments: {} }),
      headers: { 'content-type': 'application/json', ...(token ? { Cookie: `${SESSION_COOKIE}=${token}` } : {}) },
    });
    assert.equal((await attemptComputer()).status, 403, 'unauthenticated LAN cannot control enrolled desktop');
    assert.equal((await attemptComputer(local.token)).status, 403, 'local password session cannot control enrolled desktop');
    assert.equal((await attemptComputer(other.token)).status, 403, 'another Pocket ID identity cannot control enrolled desktop');
    assert.equal((await attemptComputer(owner.token)).status, 200, 'enrolling identity can use authorized desktop tools');
    assert.equal((await server.request('/remote-computers/selected', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId: undefined }),
    })).status, 403, 'LAN client cannot de-select owner desktop');
    assert.equal((await server.request(`/remote-computers/${deviceId}`, { method: 'DELETE' })).status, 403);
    assert.equal((await server.request(`/remote-computers/${deviceId}`, {
      method: 'DELETE', headers: { Cookie: `${SESSION_COOKIE}=${other.token}` },
    })).status, 403);
    assert.equal((await server.request(`/remote-computers/${deviceId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }),
    })).status, 403);

    const repeated = await enroll(owner.token);
    assert.equal(repeated.status, 200);
    assert.deepEqual(await repeated.json(), body);
    assert.equal((await enroll(other.token)).status, 403);
    assert.equal((await enroll(owner.token, { 'X-Gajae-Device-Credential': randomBytes(32).toString('base64url') })).status, 403);
    registry.update(deviceId, { enabled: false });
    assert.equal((await enroll(owner.token)).status, 403);
    assert.equal((await server.request(`/remote-computers/${deviceId}`, {
      method: 'DELETE', headers: { Cookie: `${SESSION_COOKIE}=${owner.token}` },
    })).status, 204, 'the enrolling identity can revoke the device via the native toggle endpoint');
    assert.equal((await enroll(owner.token)).status, 403);
    assert.deepEqual(registry.list(), []);
    revokeAllSessions();
    assert.equal((await enroll(owner.token)).status, 401);
  } finally {
    await server.close();
  }
});

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('the public browser API forwards native browser commands and removes legacy input forwarding', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createBrowserAutomationRouter(fakeService(calls)));
  try {
    assert.equal((await server.request('/qa-session/open', json({ url: 'https://example.test', allowDownload: false }))).status, 200);
    assert.equal((await server.request('/qa-session/command', json({ command: { action: 'observe' } }))).status, 200);
    assert.equal((await server.request('/qa-session/input', json({ input: { kind: 'text', text: 'hello' } }))).status, 404);
    assert.equal((await server.request('/qa-session', { method: 'DELETE' })).status, 200);
    assert.deepEqual(calls, [
      { method: 'open', sessionId: 'qa-session', payload: { url: 'https://example.test' } },
      { method: 'command', sessionId: 'qa-session', payload: { action: 'observe' } },
      { method: 'close', sessionId: 'qa-session' },
    ]);
  } finally {
    await server.close();
  }
});

test('automation routes exercise a fake computer backend and persistent grant revoke flow', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    const call = await server.request('/computer/qa-session/call', json({ tool: 'desktop_list_apps', arguments: {} }));
    assert.equal(call.status, 200);
    assert.deepEqual(await call.json(), { content: [{ type: 'text', text: 'fake CUA result' }] });

    const granted = await server.request('/grants', json({
      kind: 'application',
      value: 'com.apple.TextEdit',
      scope: 'always',
    }));
    assert.equal(granted.status, 200);
    assert.equal((await granted.json() as unknown[]).length, 1);

    const revoked = await server.request('/grants', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'application', value: 'com.apple.TextEdit' }),
    });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await revoked.json(), []);
    assert.deepEqual(calls, [
      { method: 'computer:desktop_list_apps', sessionId: 'qa-session', payload: {} },
      { method: 'grant', payload: { kind: 'application', value: 'com.apple.TextEdit', scope: 'always' } },
      { method: 'revoke', payload: { kind: 'application', value: 'com.apple.TextEdit' } },
    ]);
  } finally {
    await server.close();
  }
});

test('disabling remote computer access immediately disconnects active work', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    const response = await server.request('/remote-computers/device-123', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [
      { method: 'remoteDevices.update' },
      { method: 'remoteComputerHub.disconnect', payload: 'device-123' },
    ]);
  } finally {
    await server.close();
  }
});

test('removing a remote device disconnects its live hub connection before revoking it', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    const response = await server.request('/remote-computers/device-123', { method: 'DELETE' });
    assert.equal(response.status, 204);
    assert.deepEqual(calls, [
      { method: 'remoteComputerHub.disconnect', payload: 'device-123' },
      { method: 'remoteDevices.revoke', payload: 'device-123' },
    ]);
  } finally {
    await server.close();
  }
});

test('the remote-computers events stream pushes a changed event instead of requiring the client to poll', async () => {
  const calls: RecordedCall[] = [];
  const service = fakeService(calls);
  const server = await serve(createAutomationRouter(service));
  try {
    const controller = new AbortController();
    const response = await server.request('/remote-computers/events', { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const readUntil = async (marker: string) => {
      while (!buffer.includes(marker)) {
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended before marker arrived');
        buffer += decoder.decode(value);
      }
    };
    try {
      await readUntil(':ok');
      service.remoteComputerHub.notifyDevicesChanged();
      await readUntil('event: changed');
    } finally {
      controller.abort();
    }
  } finally {
    await server.close();
  }
});

test('the browser backend setting defaults to Built-in, persists an explicit Aside choice, and rejects legacy native writes', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    const initial = await server.request('/browser-backend');
    assert.equal(initial.status, 200);
    assert.deepEqual(await initial.json(), { backend: 'builtin', backends: ['builtin', 'aside', 'ego'] });

    const chosen = await server.request('/browser-backend', { ...json({ backend: 'aside' }), method: 'PUT' });
    assert.equal(chosen.status, 200);
    assert.deepEqual(await chosen.json(), { backend: 'aside', backends: ['builtin', 'aside', 'ego'] });
    assert.deepEqual(await (await server.request('/browser-backend')).json(), { backend: 'aside', backends: ['builtin', 'aside', 'ego'] });

    for (const body of [{}, { backend: 'native' }, { backend: 'puppeteer' }, { backend: 'Aside' }, { backend: 'Ego' }, { backend: null }, { backend: ['aside'] }]) {
      const response = await server.request('/browser-backend', { ...json(body), method: 'PUT' });
      assert.equal(response.status, 400, JSON.stringify(body));
      await response.text();
    }
    assert.deepEqual(await (await server.request('/browser-backend')).json(), { backend: 'aside', backends: ['builtin', 'aside', 'ego'] });

    const restored = await server.request('/browser-backend', { ...json({ backend: 'builtin' }), method: 'PUT' });
    assert.equal(restored.status, 200);
    assert.deepEqual(calls, [
      { method: 'browserBackend.set', payload: 'aside' },
      { method: 'browserBackend.set', payload: 'builtin' },
    ]);
  } finally {
    await server.close();
  }
});

test('invalid grant revoke filters return 400 without calling the grant store', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    for (const body of [[], { scope: 'session' }, { scope: 'invalid' }, { sessionId: '../outside' }, { value: '' }, { kind: null }, { scpoe: 'always' }]) {
      const response = await server.request('/grants', { ...json(body), method: 'DELETE' });
      assert.equal(response.status, 400, JSON.stringify(body));
      await response.text();
    }
    assert.deepEqual(calls, []);
  } finally {
    await server.close();
  }
});

test('Ego readiness GET is filesystem-only and the connection test is explicit, with no path disclosure', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    const readiness = await server.request('/ego-readiness');
    assert.equal(readiness.status, 200);
    assert.deepEqual((await readiness.json() as { warnings: string[] }).warnings, ['ego_not_connected']);
    assert.deepEqual(calls, []);

    const tested = await server.request('/ego-readiness/test', { method: 'POST' });
    assert.equal(tested.status, 200);
    assert.deepEqual(await tested.json(), { ok: true, status: 'connected', cliVersion: '0.5.0.32' });
    assert.deepEqual(calls, [{ method: 'ego.test' }]);
    assert.equal(JSON.stringify(await (await server.request('/ego-readiness')).json()).includes('/home/'), false);
  } finally {
    await server.close();
  }
});

test('ego activity is session-scoped, never cached by a client, and its opt-in only accepts a boolean', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    const scoped = await server.request('/ego-activity?sessionId=session-a');
    assert.equal(scoped.status, 200);
    assert.equal(scoped.headers.get('cache-control'), 'no-store', 'personal browser state is never stored by a proxy or client');
    assert.deepEqual(((await scoped.json()) as { spaces: unknown }).spaces, [
      { id: 3, name: 'check the dashboard', pages: [{ label: 'p1', url: 'https://example.com', title: 'Example', active: true }] },
    ]);

    // Settings reads the opt-in without a session, which never observes a browser.
    assert.equal((await server.request('/ego-activity')).status, 200);

    const invalid = await server.request('/ego-activity?sessionId=../../etc/passwd');
    assert.equal(invalid.status, 400);

    assert.equal((await server.request('/ego-activity', { ...json({ enabled: true }), method: 'PUT' })).status, 200);
    assert.equal((await server.request('/ego-activity', { ...json({ enabled: 'yes' }), method: 'PUT' })).status, 400);

    assert.deepEqual(calls, [
      { method: 'egoActivity.snapshot', sessionId: 'session-a' },
      { method: 'egoActivity.snapshot' },
      { method: 'egoActivity.set', payload: true },
    ], 'an invalid session id never reaches the service');
  } finally {
    await server.close();
  }
});

test('an ego frame is served as bytes, never stored, and 404s unless the page is this session\'s', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    const frame = await server.request('/ego-activity/frame?sessionId=session-a&space=3&page=p1');
    assert.equal(frame.status, 200);
    assert.equal(frame.headers.get('content-type'), 'image/jpeg');
    assert.equal(frame.headers.get('cache-control'), 'no-store');
    assert.deepEqual([...new Uint8Array(await frame.arrayBuffer())], [0xff, 0xd8, 0xff, 0xd9]);

    // The service declines an unattributed page; the route says so without detail.
    assert.equal((await server.request('/ego-activity/frame?sessionId=session-a&space=3&page=p9')).status, 404);

    for (const bad of [
      '/ego-activity/frame?space=3&page=p1',
      '/ego-activity/frame?sessionId=../../etc&space=3&page=p1',
      '/ego-activity/frame?sessionId=session-a&space=0&page=p1',
      '/ego-activity/frame?sessionId=session-a&space=abc&page=p1',
      '/ego-activity/frame?sessionId=session-a&space=3',
    ]) {
      assert.equal((await server.request(bad)).status, 400, bad);
    }

    assert.deepEqual(calls.filter((call) => call.method === 'egoActivity.frame').map((call) => call.payload), ['3:p1', '3:p9'],
      'a malformed request never reaches the service');
  } finally {
    await server.close();
  }
});

test('the frame opt-in is separate from the activity opt-in and is boolean-only', async () => {
  const calls: RecordedCall[] = [];
  const server = await serve(createAutomationRouter(fakeService(calls)));
  try {
    assert.equal((await server.request('/ego-activity', { ...json({ frames: true }), method: 'PUT' })).status, 200);
    assert.equal((await server.request('/ego-activity', { ...json({ frames: 'yes' }), method: 'PUT' })).status, 400);
    assert.equal((await server.request('/ego-activity', { ...json({}), method: 'PUT' })).status, 400);
    assert.deepEqual(calls.map((call) => call.method), ['egoActivity.setFrames']);
  } finally {
    await server.close();
  }
});

test('an unsupported backend list rejects Ego without rewriting the stored choice', async () => {
  const calls: RecordedCall[] = [];
  const service = fakeService(calls) as unknown as { browserBackends: () => readonly string[] } & AutomationService;
  service.browserBackends = () => ['builtin', 'aside'];
  const server = await serve(createAutomationRouter(service));
  try {
    const response = await server.request('/browser-backend', { ...json({ backend: 'ego' }), method: 'PUT' });
    assert.equal(response.status, 400);
    assert.equal(calls.some((call) => call.method === 'browserBackend.set'), false);
  } finally {
    await server.close();
  }
});
