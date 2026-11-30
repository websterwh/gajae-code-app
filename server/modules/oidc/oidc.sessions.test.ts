import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { closeConnection } from '@/modules/database/index.js';

import { createSession, readSession, refreshSession, revokeAllSessions, revokeSession, SESSION_COOKIE } from './oidc.sessions.js';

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
