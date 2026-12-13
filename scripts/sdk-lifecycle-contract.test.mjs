import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import '../patches/gjc-sdk-lifecycle/manifest.test.mjs';
import { applySdkLifecyclePatch } from './apply-sdk-lifecycle-patch.mjs';

test('installed patched SDK passes the real retained-lifetime contract with isolated fixture data', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'patches/gjc-sdk-lifecycle/manifest.json'), 'utf8'));
  await applySdkLifecyclePatch(root, manifest, { checkOnly: true });
  const bun = path.join(root, 'dist-native', process.platform === 'win32' ? 'bun.exe' : 'bun');
  const version = spawnSync(bun, ['--version'], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(version.status, 0, version.error?.message ?? version.stderr);
  assert.equal(version.stdout.trim(), '1.4.0');
  const env = { ...process.env, GJC_SDK_LIFECYCLE_CANDIDATE: root };
  for (const key of ['TMUX', 'TMUX_PANE', 'KITTY_WINDOW_ID', 'TERM_SESSION_ID', 'WT_SESSION']) delete env[key];
  // The candidate dependencies are read-only; every test creates its own data
  // directory and offline provider. Nothing is copied into a shipped payload.
  // Bun's test discovery opens a directory descriptor for every directory
  // beneath cwd, even when one test file is named explicitly. Running from
  // the repository root (which includes node_modules and generated build
  // trees) can exceed macOS kern.maxfilesperproc before imports complete.
  // Use an empty temporary cwd while keeping the test file absolute so module
  // resolution remains anchored to the repository source file.
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'gjc-sdk-lifecycle-run-'));
  try {
    const result = spawnSync(bun, ['test', path.join(root, 'patches/gjc-sdk-lifecycle/lifecycle.bun.test.ts')], {
      cwd, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 2 * 1024 * 1024,
    });
    assert.equal(result.status, 0, result.error?.message ?? `${result.stdout}\n${result.stderr}`);
    // Bun emits its structured node:test compatibility events on stdout when
    // launched without a TTY. Count actual passing events rather than relying
    // on the human-readable terminal summary being present in stderr.
    const events = [...result.stdout.matchAll(/\u0000bun:test:run\u0000(\{[^\u0000]+\})/gu)]
      .map(([, json]) => JSON.parse(json));
    assert.ok(events.some((event) => event.type === 'test:pass'), 'Bun emitted no passing test events.');
    assert.equal(events.filter((event) => event.type === 'test:fail').length, 0, 'Bun emitted failed test events.');
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
