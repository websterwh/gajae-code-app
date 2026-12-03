import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { listWebCliSessions } from './cli-web-sessions.js';
import { selectWebSession } from './cli-web-sessions-extension.js';

test('web CLI index reads web titles across worktrees without modifying rows or admitting missing/archived files', async t => {
  const root = await mkdtemp(path.join(tmpdir(), "web-cli-owner's-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const database = path.join(root, 'app.db');
  const file = path.join(root, 'native.jsonl');
  await writeFile(file, 'fixture');
  const db = new Database(database);
  db.exec('CREATE TABLE sessions(session_id TEXT,provider TEXT,provider_session_id TEXT,custom_name TEXT,project_path TEXT,jsonl_path TEXT,isArchived INTEGER,updated_at TEXT)');
  const insert = db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)');
  insert.run('gmail-app', 'gjc', 'gmail-native', 'gmail', '/workspace/morphe-lsposed', file, 0, '1');
  insert.run('missing', 'gjc', 'missing-native', 'missing', '/workspace/highway', file+'missing', 0, '2');
  insert.run('archived', 'gjc', 'archived-native', 'archived', '/workspace/highway', file, 1, '3');
  try {
    assert.deepEqual(await listWebCliSessions(database), [{ id: 'gmail-app', nativeId: 'gmail-native', title: 'gmail', workspace: 'morphe-lsposed', file }]);
    const script = `import register from ${JSON.stringify(new URL('./cli-web-sessions-extension.ts', import.meta.url).href)};
      let handler; register({registerCommand(name, options) { if(name==='web-resume') handler=options.handler; }});
      const labels=[]; const switched=[];
      await handler('gmail', {hasUI:true,isIdle:()=>true,ui:{notify(message){throw new Error(message);},async select(title,options){labels.push(...options);return options[0];}},async switchSession(file){switched.push(file);return {cancelled:false};}});
      console.log(JSON.stringify({labels,switched}));`;
    const runtime = path.join(process.cwd(), 'dist-native', process.platform === 'win32' ? 'bun.exe' : 'bun');
    const { stdout } = await promisify(execFile)(runtime, ['--eval', script], { env: { ...process.env, DATABASE_PATH: database }, timeout: 10_000 });
    const selected = JSON.parse(stdout);
    assert.deepEqual(selected.switched, [file]);
    assert.match(selected.labels[0], /gmail.*morphe-lsposed.*gmail-native/);
    assert.equal((db.prepare('SELECT count(*) AS count FROM sessions').get() as { count: number }).count, 3);
  } finally { db.close(); }
});

test('web picker filters web titles and delegates the actual path to guarded SDK switching; cancel and busy do not switch', async () => {
  const switched: string[] = [];
  const choices: string[][] = [];
  const notices: string[] = [];
  let cancel = false;
  let idle = true;
  const ctx = { hasUI: true, isIdle: () => idle, ui: { notify: (message: string) => notices.push(message), select: async (_title: string, options: string[]) => { choices.push(options); return cancel ? undefined : options[0]; } }, switchSession: async (file: string) => { switched.push(file); return { cancelled: false }; } } as unknown as Parameters<typeof selectWebSession>[1];
  const list = async () => [{ id: 'app', nativeId: 'native', title: 'gmail', workspace: 'morphe-lsposed', file: '/actual/worktree/native.jsonl' }];
  await selectWebSession('gmail', ctx, list);
  assert.deepEqual(switched, ['/actual/worktree/native.jsonl']);
  assert.match(choices[0][0], /gmail.*morphe-lsposed.*native/);
  cancel = true;
  await selectWebSession('', ctx, list);
  assert.equal(switched.length, 1);
  idle = false;
  await selectWebSession('', ctx, list);
  assert.equal(choices.length, 2);
  assert.match(notices[0], /finish/);
});
