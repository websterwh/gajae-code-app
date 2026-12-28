import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection } from '../modules/database/index.js';

import { createSessionDraftsRouter } from './session-drafts.js';

test('session drafts are stored per user and session, enforce tombstones/revisions, and broadcast metadata only', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-session-drafts-'));
  const previousDb = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  const events = [];
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use((request, _response, next) => { request.user = { id: Number(request.get('x-user') ?? 1) }; next(); });
  app.use('/', createSessionDraftsRouter({ broadcast: (event) => events.push(event) }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    await rm(directory, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path = '/', user = 1) => (await fetch(`${base}${path}`, { headers: { 'x-user': String(user) } })).json();
  const put = (sessionId, body, user = 1) => fetch(`${base}/${encodeURIComponent(sessionId)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-user': String(user) },
    body: JSON.stringify(body),
  });
  const del = (sessionId, query = '', user = 1) => fetch(`${base}/${encodeURIComponent(sessionId)}${query}`, {
    method: 'DELETE',
    headers: { 'x-user': String(user) },
  });

  // Initial state is absent (revision 0) and list is empty.
  assert.deepEqual(await get('/session-a'), { sessionId: 'session-a', input: '', revision: 0, updatedAt: 0 });
  assert.deepEqual(await get('/'), { drafts: [] });

  // Saving an empty draft when none exists is a no-op (no revision bump, no broadcast).
  const noopRes = await put('session-a', { input: '', revision: 0 });
  assert.equal(noopRes.status, 200);
  assert.deepEqual(await noopRes.json(), { sessionId: 'session-a', input: '', revision: 0, updatedAt: 0 });
  assert.equal(events.length, 0);

  // Create draft for user 1.
  const firstRes = await put('session-a', { input: 'hello from phone', revision: 0 });
  assert.equal(firstRes.status, 200);
  const first = await firstRes.json();
  assert.equal(first.sessionId, 'session-a');
  assert.equal(first.input, 'hello from phone');
  assert.equal(first.revision, 1);
  assert.ok(first.updatedAt > 0);

  // User 2 cannot see user 1's draft.
  assert.deepEqual(await get('/session-a', 2), { sessionId: 'session-a', input: '', revision: 0, updatedAt: 0 });
  assert.deepEqual(await get('/', 2), { drafts: [] });

  // List returns non-empty drafts for user 1.
  assert.deepEqual(await get('/'), { drafts: [first] });

  // Identical write does not bump revision or broadcast again.
  const sameRes = await put('session-a', { input: 'hello from phone', revision: 1 });
  assert.equal(sameRes.status, 200);
  assert.equal((await sameRes.json()).revision, 1);
  assert.equal(events.length, 1);

  // Stale revision returns 409 with current draft state.
  const staleRes = await put('session-a', { input: 'stale edit', revision: 0 });
  assert.equal(staleRes.status, 409);
  assert.deepEqual(await staleRes.json(), first);

  // Clearing via DELETE writes an empty tombstone with bumped revision and hides from list.
  const delRes = await del('session-a', '?revision=1');
  assert.equal(delRes.status, 200);
  const cleared = await delRes.json();
  assert.equal(cleared.input, '');
  assert.equal(cleared.revision, 2);
  assert.deepEqual(await get('/'), { drafts: [] });

  // A stale writer trying to resurrect the draft from revision 1 is rejected.
  const resurrect = await put('session-a', { input: 'old text', revision: 1 });
  assert.equal(resurrect.status, 409);
  assert.deepEqual(await resurrect.json(), cleared);

  // Omitting revision performs last-write-wins update.
  const lww = await (await put('session-a', { input: 'latest text' })).json();
  assert.equal(lww.revision, 3);
  assert.equal(lww.input, 'latest text');

  // Draft-tab ids and invalid payloads are rejected.
  assert.equal((await fetch(`${base}/${encodeURIComponent('draft-tab:1')}`)).status, 400);
  assert.equal((await put('session-a', { input: 123 })).status, 400);
  assert.equal((await put('session-a', { input: 'x', revision: -1 })).status, 400);
  assert.equal((await put('session-a', { input: 'x', revision: 'abc' })).status, 400);
  assert.equal((await put('session-a', { input: 'a'.repeat(512 * 1024 + 1) })).status, 400);

  // Broadcast frames never include draft text.
  assert.equal(events.length, 3);
  for (const event of events) {
    assert.equal(event.kind, 'session_draft_changed');
    assert.equal(event.sessionId, 'session-a');
    assert.equal('input' in event, false);
  }
});
