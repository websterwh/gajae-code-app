import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection } from '@/modules/database/index.js';

import { mergeOidcConfig, writeOidcConfig } from './oidc.config.js';
import { createOidcRouter } from './oidc.routes.js';
import { createSession, readSession, refreshSession, revokeAllSessions, revokeSession, SESSION_COOKIE, TRANSACTION_COOKIE, wantsPersistentSession } from './oidc.sessions.js';

test('opaque sessions expire, refresh within their absolute lifetime, and can be revoked', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-auth-sessions-'));
  const previousDb = process.env.DATABASE_PATH;
  const previousMax = process.env.GAJAE_SESSION_MAX_HOURS;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  process.env.GAJAE_SESSION_MAX_HOURS = '24';
  try {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const identity = { sub: 'owner', email: 'owner@example.test' };
    const session = createSession(identity, now);
    const cookie = SESSION_COOKIE + '=' + session.token;
    assert.equal(readSession(cookie, now)?.sub, 'owner');
    assert.equal(readSession(cookie, now + 12 * hour), null);
    assert.equal(refreshSession(cookie, now + 11 * hour)?.expiresAt, now + 23 * hour);
    assert.equal(refreshSession(cookie, now + 22 * hour)?.expiresAt, now + 24 * hour);
    assert.equal(readSession(cookie, now + 24 * hour), null);
    assert.equal(refreshSession(cookie, now + 24 * hour), null);
    const another = createSession(identity, now);
    const anotherCookie = SESSION_COOKIE + '=' + another.token;
    revokeSession(anotherCookie);
    assert.equal(readSession(anotherCookie, now), null);
    assert.equal(refreshSession(anotherCookie, now), null);
    const third = createSession(identity, now);
    revokeAllSessions();
    assert.equal(readSession(SESSION_COOKIE + '=' + third.token, now), null);
    assert.equal(readSession(SESSION_COOKIE + '=%', now), null);
  } finally {
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    if (previousMax === undefined) delete process.env.GAJAE_SESSION_MAX_HOURS;
    else process.env.GAJAE_SESSION_MAX_HOURS = previousMax;
    await rm(directory, { recursive: true, force: true });
  }
});

test('GET and POST logout revoke only the current session and never call the provider', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-app-logout-'));
  const previousDb = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  const app = express();
  let providerRequests = 0;
  app.get('/provider/*path', (_request, response) => {
    providerRequests++;
    response.sendStatus(503);
  });
  app.use('/api/auth/oidc', createOidcRouter());
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = 'http://127.0.0.1:' + address.port;
    writeOidcConfig(mergeOidcConfig({ enabled: true, issuer: origin + '/provider', clientId: 'test', clientSecret: 'test' }));
    const identity = { sub: 'owner', email: 'owner@example.test' };
    const otherCookie = SESSION_COOKIE + '=' + createSession(identity).token;
    for (const method of ['GET', 'POST']) {
      const cookie = SESSION_COOKIE + '=' + createSession(identity).token;
      const response = await fetch(origin + '/api/auth/oidc/logout', { method, headers: { cookie }, redirect: 'manual' });
      if (method === 'GET') {
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('location'), '/login');
      } else {
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { success: true, data: { signedOut: true, logoutUrl: '/login' } });
      }
      const cleared = response.headers.getSetCookie();
      assert.ok(cleared.some(value => value.startsWith(SESSION_COOKIE + '=') && /Max-Age=0/u.test(value)));
      assert.ok(cleared.some(value => value.startsWith(TRANSACTION_COOKIE + '=') && /Max-Age=0/u.test(value)));
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(readSession(cookie), null);
      assert.ok(readSession(otherCookie));
    }
    assert.equal(providerRequests, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    await rm(directory, { recursive: true, force: true });
  }
});

test('mobile sessions outlive a browser session but stay bounded, revocable and capped by the operator', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-mobile-sessions-'));
  const previousDb = process.env.DATABASE_PATH;
  const previousMax = process.env.GAJAE_SESSION_MAX_HOURS;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  delete process.env.GAJAE_SESSION_MAX_HOURS;
  try {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const identity = { sub: 'owner', email: 'owner@example.test', persistent: true };
    const cookie = SESSION_COOKIE + '=' + createSession(identity, now).token;
    assert.ok(readSession(cookie, now + 29 * day));
    assert.equal(readSession(cookie, now + 30 * day), null);
    assert.equal(refreshSession(cookie, now + 29 * day)?.expiresAt, now + 59 * day);
    for (let at = 58; at < 365; at += 29) assert.ok(refreshSession(cookie, now + at * day));
    assert.equal(refreshSession(cookie, now + 365 * day), null);
    revokeSession(cookie);
    assert.equal(readSession(cookie, now), null);

    process.env.GAJAE_SESSION_MAX_HOURS = '24';
    assert.equal(createSession(identity, now).expiresAt, now + day);

    assert.equal(wantsPersistentSession('Mozilla/5.0 (Linux; Android 16) GajaeMobile/0.1.0'), true);
    for (const agent of [undefined, '', 'Mozilla/5.0', 'NotGajaeMobile/1', 'GajaeMobile']) {
      assert.equal(wantsPersistentSession(agent), false);
    }
  } finally {
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    if (previousMax === undefined) delete process.env.GAJAE_SESSION_MAX_HOURS;
    else process.env.GAJAE_SESSION_MAX_HOURS = previousMax;
    await rm(directory, { recursive: true, force: true });
  }
});
