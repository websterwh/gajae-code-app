import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { Request, Response } from 'express';

import { closeConnection, initializeDatabase } from '../modules/database/index.js';
import { createSession, revokeSession, SESSION_COOKIE } from '../modules/oidc/oidc.sessions.js';
import { createGjcAppFactory } from '../app-factory.js';

import { hasValidApiKey, validateApiKey } from './auth.js';

test('an owner cookie and deployment key are alternative API credentials', async () => {
  const previous = { database: process.env.DATABASE_PATH, key: process.env.API_KEY };
  const root = await mkdtemp(path.join(tmpdir(), 'api-cookie-'));
  process.env.DATABASE_PATH = path.join(root, 'fixture.sqlite');
  process.env.API_KEY = 'fixture-key';
  try {
    await initializeDatabase();
    const session = createSession({ sub: 'local:test', email: 'test' });
    const cookie = `${SESSION_COOKIE}=${session.token}`;
    assert.equal(hasValidApiKey({ headers: { cookie } }), true);
    assert.equal(hasValidApiKey({ headers: { 'x-api-key': 'fixture-key' } }), true);
    assert.equal(hasValidApiKey({ headers: {} }), false);
    revokeSession(cookie);
    assert.equal(hasValidApiKey({ headers: { cookie } }), false);
  } finally {
    closeConnection();
    if (previous.database === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous.database;
    if (previous.key === undefined) delete process.env.API_KEY; else process.env.API_KEY = previous.key;
    await rm(root, { recursive: true, force: true });
  }
});


test('deployment keys do not block the public OIDC bootstrap or exempt settings writes', async () => {
  const previous = process.env.API_KEY;
  process.env.API_KEY = 'fixture-key';
  const next = (_req: unknown, _res: unknown, done: () => void) => done();
  const factory = createGjcAppFactory({ authority: {}, orchestrator: { deps: {} }, gitService: {}, projection: { publish() {} }, terminalNotificationAdapter: undefined,
    authenticateWebSocket: () => false, authenticateGjcRoute: next, validateApiKey, chat: {}, shell: {} });
  for (const name of ['status', 'start', 'callback', 'config']) factory.app.get('/api/auth/oidc/' + name, (_req: Request, res: Response) => res.json({ ok: true }));
  factory.server.listen(0, '127.0.0.1');
  await once(factory.server, 'listening');
  try {
    const address = factory.server.address();
    assert.ok(address && typeof address !== 'string');
    const root = `http://127.0.0.1:${address.port}`;
    for (const name of ['status', 'start', 'callback']) assert.equal((await fetch(root + '/api/auth/oidc/' + name)).status, 200);
    assert.equal((await fetch(root + '/api/auth/oidc/config')).status, 401);
  } finally {
    factory.wss.close(); factory.server.closeAllConnections();
    await new Promise<void>(resolve => factory.server.close(() => resolve()));
    if (previous === undefined) delete process.env.API_KEY; else process.env.API_KEY = previous;
  }
});
