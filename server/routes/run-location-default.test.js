import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection } from '../modules/database/index.js';

import { createRunLocationDefaultRouter } from './run-location-default.js';

test('run location default is stored per user, validates booleans and announces each change', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-run-location-default-'));
  const previousDb = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  const events = [];
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.user = { id: Number(request.get('x-user') ?? 1) }; next(); });
  app.use('/', createRunLocationDefaultRouter({ broadcast: (event) => events.push(event) }));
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
  const put = (defaultUseWorktree, user = 1) => fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-user': String(user) },
    body: JSON.stringify({ defaultUseWorktree }),
  });

  assert.deepEqual(await get(), { revision: 0, defaultUseWorktree: true });
  assert.deepEqual(await (await put(false)).json(), { revision: 1, defaultUseWorktree: false });
  assert.deepEqual(await get(), { revision: 1, defaultUseWorktree: false });
  assert.deepEqual(await get(2), { revision: 0, defaultUseWorktree: true });

  assert.deepEqual(await (await put(true)).json(), { revision: 2, defaultUseWorktree: true });
  assert.deepEqual(await get(), { revision: 2, defaultUseWorktree: true });

  for (const invalid of [undefined, null, 'true', 1, {}]) {
    assert.equal((await put(invalid)).status, 400);
  }
  assert.deepEqual(events, [
    { kind: 'run_location_default_changed', revision: 1, defaultUseWorktree: false },
    { kind: 'run_location_default_changed', revision: 2, defaultUseWorktree: true },
  ]);
});
