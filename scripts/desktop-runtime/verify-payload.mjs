#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const supplied = path.resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('Usage: verify-payload.mjs <server-payload | .app bundle>');
const payload = supplied.endsWith('.app')
  ? path.join(supplied, 'Contents', 'Resources', 'server-payload')
  : path.basename(supplied) === 'server-payload' ? supplied : path.join(supplied, 'server-payload');
const windows = process.platform === 'win32';
const required = [
  'package.json', 'dist/index.html', 'dist-server/server/index.js',
  'server/gjc-runtime-manifest.json', 'shared', 'public', 'node_modules',
  path.join('node_modules', '@gajae-code', 'coding-agent', 'bin', 'gjc.js'),
  windows ? 'node.exe' : 'node',
  path.join('dist-native', windows ? 'bun.exe' : 'bun'),
  path.join('dist-native', windows ? 'gajae-core.exe' : 'gajae-core'),
];

for (const relative of required) {
  const stat = await fs.stat(path.join(payload, relative)).catch(() => null);
  const directory = ['node_modules', 'shared', 'public'].includes(relative);
  if (!stat || (directory ? !stat.isDirectory() : !stat.isFile())) {
    throw new Error(`Packaged server payload is incomplete: ${relative} is missing from ${payload}`);
  }
}

async function executable(relative, minimumBytes) {
  const file = path.join(payload, relative);
  const stat = await fs.stat(file);
  if (stat.size < minimumBytes) throw new Error(`Packaged executable is unexpectedly small: ${relative} (${stat.size} bytes)`);
  if (!windows && (stat.mode & 0o111) === 0) throw new Error(`Packaged executable is not executable: ${relative}`);
  const result = spawnSync(file, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error(`${relative} could not execute: ${result.error?.message || result.stderr || result.status}`);
  }
  return (result.stdout || '').trim();
}

const nodeVersion = await executable(windows ? 'node.exe' : 'node', 10 * 1024 * 1024);
const bunPath = path.join(payload, 'dist-native', windows ? 'bun.exe' : 'bun');
const bunVersion = await executable(path.join('dist-native', windows ? 'bun.exe' : 'bun'), 10 * 1024 * 1024);
const corePath = path.join(payload, 'dist-native', windows ? 'gajae-core.exe' : 'gajae-core');
const coreStat = await fs.stat(corePath);
if (coreStat.size < 1024 * 1024 || (!windows && (coreStat.mode & 0o111) === 0)) {
  throw new Error('The packaged native GJC core is missing, truncated or not executable.');
}
const coreVersion = await executable(path.join('dist-native', windows ? 'gajae-core.exe' : 'gajae-core'), 1024 * 1024);
const cli = spawnSync(bunPath, [
  path.join(payload, 'node_modules', '@gajae-code', 'coding-agent', 'bin', 'gjc.js'), '--version',
], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
if (cli.error || cli.status !== 0 || !/^gjc\//u.test((cli.stdout || '').trim())) {
  throw new Error(`The bundled GJC CLI entrypoint could not execute: ${cli.error?.message || cli.stderr || cli.stdout || cli.status}`);
}

if (supplied.endsWith('.app')) {
  const plist = path.join(supplied, 'Contents', 'Info.plist');
  const identity = spawnSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist], { encoding: 'utf8' });
  if (identity.status !== 0 || !identity.stdout.trim()) throw new Error('The macOS app bundle has no readable bundle identifier.');
  console.log(`Verified app identity: ${identity.stdout.trim()}`);
}

console.log(JSON.stringify({ payload, nodeVersion, bunVersion, coreVersion, cliVersion: cli.stdout.trim(), nativeCoreBytes: coreStat.size, requiredFiles: required.length }, null, 2));
