#!/usr/bin/env node
// Read the SDK through its required Bun runtime. Keep app-authored labels and
// groups, but derive preset membership, order and model roles from the SDK.
import { execFile as execFileCallback } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'server/modules/providers/list/gjc/gjc-builtin-model-profiles.ts');
const bun = path.join(root, 'dist-native', process.platform === 'win32' ? 'bun.exe' : 'bun');
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--update')) throw new Error('Usage: generate-builtin-model-profiles.mjs [--update]');
const source = `
  import { BUILTIN_MODEL_PROFILES } from '@gajae-code/coding-agent/config/model-profiles';
  import { GJC_BUILTIN_MODEL_PROFILES } from './server/modules/providers/list/gjc/gjc-builtin-model-profiles.ts';
  console.log(JSON.stringify({ sdk: BUILTIN_MODEL_PROFILES.map(({ name, modelMapping }) => ({ name, modelMapping })), existing: GJC_BUILTIN_MODEL_PROFILES }));
`;
const { stdout } = await promisify(execFileCallback)(bun, ['--eval', source], { cwd: root, maxBuffer: 4 * 1024 * 1024 });
const { sdk, existing } = JSON.parse(stdout.trim().split('\n').at(-1));
if (!Array.isArray(sdk) || !sdk.length || !Array.isArray(existing)) throw new Error('Invalid SDK profile inventory.');
const labels = new Map(existing.map(({ name, label, group }) => [name, { label, group }]));
const seen = new Set();
const roles = ['default', 'planner', 'executor', 'architect', 'critic'];
const profiles = sdk.map(({ name, modelMapping }) => {
  if (typeof name !== 'string' || !name || seen.has(name) || !modelMapping || typeof modelMapping !== 'object') {
    throw new Error('Invalid or duplicate SDK model profile: ' + name);
  }
  seen.add(name);
  const mapped = {};
  for (const role of roles) {
    const raw = modelMapping[role];
    if (raw === undefined) continue;
    const selector = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw[0] : undefined;
    if (typeof selector !== 'string' || !selector.trim()) throw new Error('Invalid selector for ' + name + '/' + role);
    mapped[role] = selector;
  }
  if (!Object.keys(mapped).length) throw new Error('Empty model mapping for ' + name);
  const display = labels.get(name) ?? { label: name.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' '), group: 'OTHER' };
  return { name, ...display, roles: mapped };
});
if (!args.includes('--update')) {
  if (JSON.stringify(profiles) !== JSON.stringify(existing)) throw new Error('SDK model presets drifted; run generator with --update.');
  console.log('SDK model presets match.');
} else {
  const version = JSON.parse(await fs.readFile(path.join(root, 'node_modules/@gajae-code/coding-agent/package.json'), 'utf8')).version;
  const current = await fs.readFile(output, 'utf8');
  const originalHeader = current.indexOf('/**');
  const generatedHeader = current.indexOf('// Generated from the installed SDK (');
  const start = originalHeader >= 0 ? originalHeader : generatedHeader;
  const marker = 'export const GJC_BUILTIN_MODEL_PROFILES: readonly GjcBuiltinModelProfile[] = ';
  if (start < 0 || !current.includes(marker)) throw new Error('Missing profile catalog structure.');
  const rendered = current.slice(0, start)
    + '// Generated from the installed SDK (' + version + ') by scripts/generate-builtin-model-profiles.mjs.\n'
    + '// Labels and groups remain app-authored; new presets default to OTHER.\n'
    + marker + JSON.stringify(profiles, null, 2) + ';\n';
  await fs.writeFile(output, rendered);
  console.log('Generated ' + profiles.length + ' built-in model profiles from SDK ' + version + '.');
}
