import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection } from '@/modules/database/index.js';

import { RemoteComputerDeviceRegistry } from '../automation/index.js';

import { mergeOidcConfig, writeOidcConfig } from './oidc.config.js';
import { createDesktopAuthRouter } from './oidc.desktop.js';
import { createSession, readSession, SESSION_COOKIE } from './oidc.sessions.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

test('native Pocket ID authorization is explicit, single-use, renewable and independently revocable', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-oidc-desktop-'));
  const previousDatabase = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'desktop.sqlite');
  t.after(async () => {
    closeConnection();
    if (previousDatabase === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabase;
    await rm(directory, { recursive: true, force: true });
  });
  writeOidcConfig(mergeOidcConfig({
    enabled: true, issuer: 'https://id.example.test', clientId: 'desktop-client',
    clientSecret: 'test-secret', allowLocal: false,
  }));
  const owner = createSession({ sub: 'owner-123', email: 'owner@example.test', idToken: 'provider-verified' });
  const passwordOnly = createSession({ sub: 'local:owner', email: 'owner@example.test' });
  const registry = new RemoteComputerDeviceRegistry();
  let disconnected = 0;
  const fake = {
    remoteDevices: registry,
    remoteComputerHub: {
      disconnect: (_id: string) => { disconnected++; },
      notifyDevicesChanged: () => undefined,
    },
    computerUseStatus: () => ({ enabled: true }),
    setComputerUseEnabled: () => true,
    startBridge: async () => undefined,
  };
  const app = express();
  app.use(express.json());
  app.use('/api/auth/oidc', createDesktopAuthRouter(async () => fake as never));
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const url = (path: string) => origin + '/api/auth/oidc' + path;
  const json = (payload: unknown, headers: Record<string, string> = {}): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Gajae-Desktop-Client': '1', ...headers },
    body: JSON.stringify(payload),
  });

  // A session-only approval must never create a companion, even when a
  // request body also contains valid-looking enrollment fields.
  const signInProof = secret();
  const signIn = { name: 'Workspace', os: 'macos', exchangeHash: hash(signInProof) };
  const begin = (payload: unknown, headers: Record<string, string> = {}) =>
    fetch(url('/desktop/sign-in'), json(payload, headers));
  assert.equal((await begin(signIn, { Origin: origin })).status, 403);
  assert.equal((await begin({ ...signIn, deviceId: randomUUID(), accessHash: hash(secret()), renewalHash: hash(secret()) })).status, 400);
  assert.equal((await begin({ ...signIn, legacyCredentialHash: hash(secret()) })).status, 400,
    'workspace-only sign-in cannot carry device migration proof');
  const loginRequest = await begin(signIn);
  assert.equal(loginRequest.status, 201);
  const login = await loginRequest.json() as { requestId: string; authorizeUrl: string };
  const viewLogin = await fetch(origin + login.authorizeUrl, { headers: { Cookie: `${SESSION_COOKIE}=${owner.token}` } });
  const loginHtml = await viewLogin.text();
  assert.match(loginHtml, /does not enable remote control/u);
  const loginCsrf = loginHtml.match(/name="csrf" value="([^"]+)"/u)?.[1];
  assert.ok(loginCsrf);
  const consent = (source: string, csrf: string) => fetch(url('/desktop/authorize'), {
    method: 'POST', headers: { Origin: source, Cookie: `${SESSION_COOKIE}=${owner.token}` },
    body: new URLSearchParams({ id: login.requestId, csrf }),
  });
  const redeem = (verifier: string) => fetch(url('/desktop/exchange'), json({ requestId: login.requestId, verifier }));
  assert.equal((await consent('null', loginCsrf)).status, 403);
  assert.equal((await consent(origin, 'wrong')).status, 403);
  assert.equal((await redeem(signInProof)).status, 202);
  assert.equal((await consent(origin, loginCsrf)).status, 200);
  assert.equal((await redeem(secret())).status, 401);
  const approved = await redeem(signInProof);
  assert.equal(approved.status, 201);
  assert.equal((await redeem(signInProof)).status, 401);
  const payload = await approved.json() as { bootstrapUrl: string };
  assert.deepEqual(Object.keys(payload), ['bootstrapUrl']);
  const consume = () => fetch(origin + payload.bootstrapUrl, { redirect: 'manual' });
  const signedIn = await consume();
  assert.equal(signedIn.status, 303);
  const loginSession = readSession(signedIn.headers.get('set-cookie') ?? '');
  assert.equal(loginSession?.sub, 'owner-123');
  assert.equal(loginSession?.desktopDeviceId, undefined);
  assert.equal(loginSession?.idToken, undefined);
  assert.equal((await consume()).status, 401);
  assert.deepEqual(registry.list(), []);

  const legacy = registry.consumePairing(registry.issuePairing().token, 'Existing MacBook', 'darwin');
  const legacyPublicIdentity = legacy.device.publicIdentity;
  const deviceId = legacy.device.id;
  const access = secret();
  const renewal = secret();
  const verifier = secret();
  const startPayload = {
    deviceId, name: 'My <Laptop>', os: 'darwin',
    accessHash: hash(access), renewalHash: hash(renewal), exchangeHash: hash(verifier),
    legacyCredentialHash: hash(legacy.credential),
  };
  const requestWithoutMarker = await fetch(url('/desktop/start'), json(startPayload, { 'X-Gajae-Desktop-Client': '0' }));
  assert.equal(requestWithoutMarker.status, 403);
  assert.equal((await fetch(url('/desktop/start'), json({ ...startPayload, legacyCredentialHash: 'not-a-hash' }))).status, 400);
  const startedResponse = await fetch(url('/desktop/start'), json(startPayload));
  assert.equal(startedResponse.status, 201);
  const started = await startedResponse.json() as { requestId: string; authorizeUrl: string };
  assert.ok(started.authorizeUrl.startsWith('/api/auth/oidc/desktop/authorize?id='));
  const exchange = (proof = verifier) => fetch(url('/desktop/exchange'), json({ requestId: started.requestId, verifier: proof }));
  assert.equal((await exchange('wrong')).status, 401);
  assert.equal((await exchange()).status, 202);
  const noLogin = await fetch(origin + started.authorizeUrl, { redirect: 'manual' });
  assert.equal(noLogin.status, 302);
  assert.ok(noLogin.headers.get('location')?.startsWith('/api/auth/oidc/start?'));
  const passwordLogin = await fetch(origin + started.authorizeUrl, { headers: { Cookie: `${SESSION_COOKIE}=${passwordOnly.token}` }, redirect: 'manual' });
  assert.equal(passwordLogin.status, 302);
  const view = await fetch(origin + started.authorizeUrl, { headers: { Cookie: `${SESSION_COOKIE}=${owner.token}` } });
  assert.equal(view.status, 200);
  assert.equal(view.headers.get('referrer-policy'), 'strict-origin');
  const html = await view.text();
  assert.ok(html.includes('My &lt;Laptop&gt;'));
  assert.equal(html.includes(access), false);
  const csrf = html.match(/name="csrf" value="([^"]+)"/u)?.[1];
  assert.ok(csrf);
  const form = new URLSearchParams({ id: started.requestId, csrf });
  const approval = (originHeader: string) => fetch(url('/desktop/authorize'), {
    method: 'POST',
    headers: {
      Cookie: `${SESSION_COOKIE}=${owner.token}`,
      Origin: originHeader,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  });
  assert.equal((await approval('null')).status, 403);
  assert.equal((await approval('https://attacker.example.test')).status, 403);
  assert.equal((await exchange()).status, 202);
  assert.equal((await approval(origin.replace('http://', 'https://'))).status, 200, 'HTTPS system-browser approval works behind HTTP TLS termination');
  const exchanged = await Promise.all([exchange(), exchange()]);
  assert.deepEqual(exchanged.map(result => result.status).sort(), [201, 401],
    'only one concurrent exchange may consume a browser-approved installation');
  const claimed = exchanged.find(result => result.status === 201)!;
  const enrollment = await claimed.json() as { device: { id: string }; accessExpiresAt: number };
  assert.equal(enrollment.device.id, deviceId);
  assert.ok(enrollment.accessExpiresAt > Date.now());
  assert.equal((await exchange()).status, 401);
  assert.equal(registry.verifyLiveCredential(deviceId, access), true);
  assert.equal(registry.verifyLiveCredential(deviceId, legacy.credential), false, 'legacy companion bearer is retired');
  assert.equal(registry.list().length, 1, 'Pocket ID migration updates the existing device instead of duplicating it');
  assert.equal(registry.list()[0]?.publicIdentity, legacyPublicIdentity, 'the existing public device identity is preserved');
  assert.equal(registry.isOidcOwner(deviceId, { issuer: 'https://id.example.test/', sub: 'owner-123' }), false);
  assert.equal(registry.isOidcOwner(deviceId, { issuer: 'https://id.example.test', sub: 'owner-123' }), true);

  const sessionPayload = { deviceId };
  const sessionRequest = (proof = renewal) => fetch(url('/desktop/session'), json(sessionPayload, {
    'X-Gajae-Desktop-Renewal': proof,
  }));
  assert.equal((await sessionRequest('wrong')).status, 401);
  const ticketResponse = await sessionRequest();
  assert.equal(ticketResponse.status, 200);
  const { bootstrapUrl } = await ticketResponse.json() as { bootstrapUrl: string };
  const bootstrap = await fetch(origin + bootstrapUrl, { redirect: 'manual' });
  assert.equal(bootstrap.status, 303);
  const cookie = bootstrap.headers.get('set-cookie') ?? '';
  assert.ok(cookie.includes('HttpOnly'));
  const token = cookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`, 'u'))?.[1];
  assert.ok(token);
  const nativeSession = readSession(`${SESSION_COOKIE}=${token}`);
  assert.equal(nativeSession?.desktopDeviceId, deviceId);
  assert.equal(nativeSession?.idToken, undefined);
  assert.equal((await fetch(origin + bootstrapUrl, { redirect: 'manual' })).status, 401, 'bootstrap ticket is one use');

  const nextAccess = secret();
  const nextRenewal = secret();
  const rotate = (proof: string) => fetch(url('/desktop/renew'), json({
    deviceId, accessHash: hash(nextAccess), renewalHash: hash(nextRenewal),
  }, { 'X-Gajae-Desktop-Renewal': proof }));
  assert.equal((await rotate('wrong')).status, 401);
  assert.equal((await rotate(renewal)).status, 200);
  assert.equal(registry.verifyLiveCredential(deviceId, access), false);
  assert.equal(registry.verifyLiveCredential(deviceId, nextAccess), true);
  assert.equal((await rotate(renewal)).status, 401, 'old renewal cannot replay');
  assert.equal((await sessionRequest()).status, 401);
  writeOidcConfig(mergeOidcConfig({ allowedGroups: ['must-reverify'] }));
  assert.equal((await sessionRequest(nextRenewal)).status, 401, 'a changed identity policy prevents persistent sign-in');
  const revoked = await fetch(url('/desktop/revoke'), json({ deviceId }, { 'X-Gajae-Desktop-Renewal': nextRenewal }));
  assert.equal(revoked.status, 204);
  assert.equal((await fetch(url('/desktop/revoke'), json({ deviceId }, { 'X-Gajae-Desktop-Renewal': nextRenewal }))).status, 204,
    'a lost revoke response can be safely retried after server state was removed');
  assert.equal((await fetch(url('/desktop/revoke'), json({ deviceId }, { 'X-Gajae-Desktop-Renewal': renewal }))).status, 401,
    'an older rotated renewal secret cannot confirm a different revocation');
  assert.equal(registry.verifyLiveCredential(deviceId, nextAccess), false);
  assert.equal((await sessionRequest(nextRenewal)).status, 401);
  assert.equal(readSession(`${SESSION_COOKIE}=${token}`), null, 'device removal revokes its restored workspace login');
  assert.ok(disconnected >= 2);
});
