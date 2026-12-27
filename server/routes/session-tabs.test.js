import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection } from '../modules/database/index.js';

import { createSessionTabsRouter } from './session-tabs.js';

test('session tabs are stored per user, reject stale writes and announce each change', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-session-tabs-'));
  const previousDb = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  const events = [];
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.user = { id: Number(request.get('x-user') ?? 1) }; next(); });
  app.use('/', createSessionTabsRouter({ broadcast: (event) => events.push(event) }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    await rm(directory, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  const get = async (user = 1) => (await fetch(url, { headers: { 'x-user': String(user) } })).json();
  const put = (revision, state) => fetch(url, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision, state }),
  });
  const state = { tabs: [{ id: 'a', title: 'Chat A', project: 'Work', pinned: true }], closed: ['old'] };

  assert.deepEqual(await get(), { revision: 0, state: { tabs: [], closed: [] } });
  assert.deepEqual(await (await put(0, state)).json(), { revision: 1 });
  assert.deepEqual(await get(), { revision: 1, state });
  assert.deepEqual((await get(2)).state.tabs, []);

  const stale = await put(0, { tabs: [], closed: [] });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { revision: 1, state });
  for (const invalid of [undefined, { tabs: [] }, { tabs: [{ id: '' }], closed: [] }, { tabs: [], closed: [1] }]) {
    assert.equal((await put(1, invalid)).status, 400);
  }
  assert.deepEqual(events, [{ kind: 'session_tabs_changed', revision: 1 }]);
});
