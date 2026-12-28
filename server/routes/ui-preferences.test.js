import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection } from '../modules/database/index.js';

import { createUiPreferencesRouter } from './ui-preferences.js';

const DEFAULTS = {
  defaultUseWorktree: true,
  showImagePreviews: true,
  voiceEnabled: false,
  voiceStreaming: false,
};

test('synced UI preferences are stored per user, validate keys/types, and announce each change', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-ui-preferences-'));
  const previousDb = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  const events = [];
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.user = { id: Number(request.get('x-user') ?? 1) }; next(); });
  app.use('/', createUiPreferencesRouter({ broadcast: (event) => events.push(event) }));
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
  const put = (body, user = 1) => fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-user': String(user) },
    body: JSON.stringify(body),
  });

  assert.deepEqual(await get(), { revision: 0, preferences: DEFAULTS });
  assert.deepEqual(await (await put({ defaultUseWorktree: false })).json(), {
    revision: 1,
    preferences: { ...DEFAULTS, defaultUseWorktree: false },
  });
  assert.deepEqual(await (await put({ showImagePreviews: false, voiceEnabled: true, voiceStreaming: true })).json(), {
    revision: 2,
    preferences: {
      defaultUseWorktree: false,
      showImagePreviews: false,
      voiceEnabled: true,
      voiceStreaming: true,
    },
  });
  assert.deepEqual(await get(2), { revision: 0, preferences: DEFAULTS });

  assert.equal((await put({})).status, 400);
  assert.equal((await put({ unknownKey: true })).status, 400);
  assert.equal((await put({ voiceEnabled: 'yes' })).status, 400);
  assert.deepEqual(events, [
    {
      kind: 'ui_preferences_changed',
      revision: 1,
      preferences: { ...DEFAULTS, defaultUseWorktree: false },
    },
    {
      kind: 'ui_preferences_changed',
      revision: 2,
      preferences: {
        defaultUseWorktree: false,
        showImagePreviews: false,
        voiceEnabled: true,
        voiceStreaming: true,
      },
    },
  ]);
});
