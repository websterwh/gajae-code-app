import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

import { createWindowsJobLaunch, GJC_WINDOWS_JOB_GUARD_ACK, GJC_WINDOWS_JOB_GUARD_READY } from './gjc-windows-job.js';
import { killWorkerTree, shouldDetachGjcWorker } from './gjc-worker-process.js';

test('standalone workers inherit the Rust-supervised process group on POSIX', () => {
  assert.equal(shouldDetachGjcWorker('darwin', true), false);
  assert.equal(shouldDetachGjcWorker('linux', true), false);
  assert.equal(shouldDetachGjcWorker('win32', true), false);
});

test('ordinary remote POSIX workers retain their private process group', () => {
  assert.equal(shouldDetachGjcWorker('darwin', false), true);
  assert.equal(shouldDetachGjcWorker('linux', false), true);
  assert.equal(shouldDetachGjcWorker('win32', false), false);
});

test('attached desktop worker termination reaps non-detached descendants without killing the parent group', async () => {
  const child = spawn(process.execPath, ['-e', [
    "const { spawn } = require('node:child_process');",
    "const nested = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    'console.log(nested.pid);',
    'setInterval(() => {}, 1000);',
  ].join(' ')], { detached: false, stdio: ['pipe', 'pipe', 'pipe'] });
  const nestedPid = await new Promise<number>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Nested worker did not start.')), 3_000);
    child.stdout.once('data', (chunk) => {
      clearTimeout(timeout);
      resolve(Number(String(chunk).trim()));
    });
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
  });
  assert.ok(Number.isInteger(nestedPid) && nestedPid > 0);
  await killWorkerTree(child, 'darwin', process.kill, false);
  assert.throws(
    () => process.kill(nestedPid, 0),
    (error: unknown) => (error as NodeJS.ErrnoException).code === 'ESRCH',
  );
});

test('Windows job-guard termination reaps the worker and nested descendants', { skip: process.platform !== 'win32' }, async () => {
  const script = [
    "const { spawn } = require('node:child_process');",
    "const nested = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    'console.log(nested.pid);',
    'setInterval(() => {}, 1000);',
  ].join(' ');
  const launch = createWindowsJobLaunch(process.execPath, ['-e', script], process.env, process.cwd());
  const guard = spawn(launch.command, launch.args, {
    env: launch.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const lines = createInterface({ input: guard.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  const ready = await iterator.next();
  assert.equal(ready.value, GJC_WINDOWS_JOB_GUARD_READY);
  guard.stdin.write(`${GJC_WINDOWS_JOB_GUARD_ACK}\n`);
  const workerChild = await iterator.next();
  const nestedPid = Number(workerChild.value);
  assert.ok(Number.isSafeInteger(nestedPid) && nestedPid > 0);
  await killWorkerTree(guard, 'win32', process.kill);
  lines.close();
  assert.throws(
    () => process.kill(nestedPid, 0),
    (error: unknown) => (error as NodeJS.ErrnoException).code === 'ESRCH',
  );
});
