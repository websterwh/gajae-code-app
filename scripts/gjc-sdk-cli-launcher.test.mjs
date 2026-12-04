import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = await fs.readFile(new URL('../deploy/docker/docker-entrypoint.sh', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('write_gjc_cli_launcher() {'), source.indexOf('\n# ==============================================================================', source.indexOf('provision_gjc_cli() {')));

test('container gjc uses patched SDK, preserves arguments and leaves standalone untouched', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gjc-sdk-launcher-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = path.join(root, 'app');
  const bin = path.join(root, 'bin');
  const sdk = path.join(app, 'node_modules/@gajae-code/coding-agent/bin/gjc.js');
  await fs.mkdir(path.dirname(sdk), { recursive: true });
  await fs.mkdir(path.join(app, 'dist-native'), { recursive: true });
  await fs.mkdir(bin);
  await fs.writeFile(sdk, '// fixture');
  await fs.mkdir(path.join(app, 'scripts'));
  await fs.writeFile(path.join(app, 'scripts/gjc-sdk-cli.mjs'), 'console.log([' + JSON.stringify(sdk) + ', ...process.argv.slice(2)].join("\\n"));');
  await fs.writeFile(path.join(app, 'dist-native/bun'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const standalone = path.join(bin, 'gjc-standalone');
  const original = '#!/bin/sh\necho standalone\n';
  await fs.writeFile(standalone, original, { mode: 0o755 });
  const setup = spawnSync('bash', ['-c', functions.replaceAll('/data/bin', bin).replaceAll('/opt/gajae-app', app) + '\nINSTALL_GJC_CLI=true\nprovision_gjc_cli'], { encoding: 'utf8', timeout: 2000 });
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(setup.stdout, /standalone binary left unchanged/u);
  assert.equal(await fs.readFile(standalone, 'utf8'), original);
  const launched = spawnSync(path.join(bin, 'gjc'), ['--resume', 'session with spaces'], { encoding: 'utf8', timeout: 2000 });
  assert.equal(launched.status, 0, launched.stderr);
  assert.deepEqual(launched.stdout.trim().split('\n'), [sdk, '--resume', 'session with spaces']);
  await fs.rm(path.join(app, 'dist-native/bun'));
  const fallback = spawnSync(path.join(bin, 'gjc'), ['--version'], { encoding: 'utf8', timeout: 2000 });
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.equal(fallback.stdout.trim(), 'standalone');
});

for (const shutdownCode of [0, 1]) {
  test(`worktree handoff waits for graceful exit and ${shutdownCode ? 'refuses failed cleanup' : 'uses the native resume route in the target folder'}`, async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gjc-sdk-handoff-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const scripts = path.join(root, 'scripts');
    const sdkDir = path.join(root, 'node_modules/@gajae-code/coding-agent/bin');
    const worktree = path.join(root, 'workspace with spaces', '.gjc-worktrees', 'gmail');
    const sessionPath = path.join(root, 'session.jsonl');
    await Promise.all([fs.mkdir(scripts, { recursive: true }), fs.mkdir(sdkDir, { recursive: true }),
      fs.mkdir(path.join(root, 'dist-native')), fs.mkdir(worktree, { recursive: true })]);
    await fs.copyFile(new URL('./gjc-sdk-cli.mjs', import.meta.url), path.join(scripts, 'gjc-sdk-cli.mjs'));
    await fs.copyFile(new URL('./gjc-resume-titles.mjs', import.meta.url), path.join(scripts, 'gjc-resume-titles.mjs'));
    await fs.symlink(fileURLToPath(new URL('../dist-native/bun', import.meta.url)), path.join(root, 'dist-native/bun'));
    await fs.writeFile(path.join(sdkDir, 'gjc.js'), `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[0] === '--resume') {
        if (!fs.existsSync(${JSON.stringify(path.join(root, 'cleaned'))})) process.exit(9);
        console.log(JSON.stringify({ cwd: process.cwd(), args }));
        process.exit(0);
      }
      process.send({ type: 'gajae-app.resume-worktree', cwd: ${JSON.stringify(worktree)}, sessionPath: ${JSON.stringify(sessionPath)} }, () => {
        setTimeout(() => { fs.writeFileSync(${JSON.stringify(path.join(root, 'cleaned'))}, 'yes'); process.exit(${shutdownCode}); }, 30);
      });
    `);
    const result = spawnSync(process.execPath, [path.join(scripts, 'gjc-sdk-cli.mjs')], {
      cwd: root, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, shutdownCode, result.stderr);
    if (shutdownCode === 0) assert.deepEqual(JSON.parse(result.stdout), { cwd: await fs.realpath(worktree), args: ['--resume', sessionPath] });
    else assert.equal(result.stdout, '');
  });
}
