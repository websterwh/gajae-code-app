import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { readResumeTitles } from './gjc-resume-titles.mjs';

test('native resume uses web labels only for requested identities without changing the app database', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gjc-resume-labels-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'app.db');
  const db = new Database(file);
  db.exec('CREATE TABLE sessions (provider TEXT, provider_session_id TEXT, custom_name TEXT, updated_at TEXT)');
  const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)');
  insert.run('gjc', 'gmail', 'Old name', '2026-12-01');
  insert.run('gjc', 'gmail', 'Gmail', '2026-12-03');
  insert.run('gjc', 'highway', 'hwyrdr morphe', '2026-12-03');
  insert.run('gjc', 'other-profile', 'Other account', '2026-12-03');
  insert.run('codex', 'legacy', 'Legacy chat', '2026-12-03');
  db.close();
  const before = await readFile(file);
  assert.deepEqual(readResumeTitles(file, ['gmail', 'highway', 'legacy']), [
    { id: 'gmail', title: 'Gmail' }, { id: 'highway', title: 'hwyrdr morphe' },
  ]);
  assert.deepEqual(await readFile(file), before);
  assert.deepEqual(readResumeTitles(path.join(root, 'missing.db'), ['gmail']), []);
  assert.deepEqual(readResumeTitles(undefined, ['gmail']), []);
});
