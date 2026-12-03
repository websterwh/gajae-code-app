import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('container CLI adds its supported web picker only to interactive launches and respects opt-out', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'gjc-wrapper-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entrypoint = readFileSync(new URL('../deploy/docker/docker-entrypoint.sh', import.meta.url), 'utf8');
  const wrapper = entrypoint.split("cat > /data/bin/gjc <<'EOF'\n")[1].split('\nEOF')[0];
  const extension = path.join(root, 'picker.js');
  writeFileSync(extension, 'fixture');
  const binary = path.join(root, 'standalone');
  writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$@"\n'); chmodSync(binary, 0o755);
  const file = path.join(root, 'gjc');
  writeFileSync(file, wrapper.replaceAll('/opt/gajae-app/dist-server/server/cli-web-sessions-extension.js', extension).replaceAll('/data/bin/gjc-standalone', binary));
  const run = args => { const r = spawnSync('sh', [file, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim().split('\n'); };
  assert.deepEqual(run([]), ['--extension', extension]);
  assert.deepEqual(run(['--resume', 'native-id']), ['--resume', 'native-id', '--extension', extension]);
  assert.deepEqual(run(['launch']), ['launch', '--extension', extension]);
  assert.deepEqual(run(['session', 'list']), ['session', 'list']);
  assert.deepEqual(run(['--no-extensions']), ['--no-extensions']);
});
