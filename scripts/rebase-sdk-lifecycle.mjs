#!/usr/bin/env node
// Replay the reviewed patch on a pristine candidate. Never guess new anchors,
// drop edits, or relax runtime verification. A failed replay writes nothing.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { applySdkLifecyclePatch } from './apply-sdk-lifecycle-patch.mjs';

const sha = (source) => createHash('sha256').update(source).digest('hex');

export function replayFile(source, edits) {
  let next = source;
  for (const [index, edit] of edits.entries()) {
    const at = next.indexOf(edit.before);
    if (at < 0 || next.indexOf(edit.before, at + 1) !== -1) {
      throw new Error('edit ' + (index + 1) + ': expected exactly one old anchor');
    }
    next = next.slice(0, at) + edit.after + next.slice(at + edit.before.length);
  }
  return next;
}

export async function rebaseManifest(root, manifest, version) {
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error('Expected an exact stable SDK version.');
  const packages = {};
  const errors = [];
  for (const name of Object.keys(manifest.packages)) {
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    if (pkg.name !== name || pkg.version !== version) throw new Error(name + ': expected ' + version + ', got ' + pkg.version);
    packages[name] = pkg.version;
  }
  const files = [];
  for (const file of manifest.files) {
    try {
      const filename = path.join(root, 'node_modules', file.package, file.path);
      const source = await fs.readFile(filename, 'utf8');
      // Replaying already patched code can conceal a bad input; use npm ci
      // --ignore-scripts to obtain the published, unmodified source.
      if (sha(source) === file.afterSha256) throw new Error('input is already patched');
      const next = replayFile(source, file.replacements);
      files.push({ ...file, beforeSha256: sha(source), afterSha256: sha(next) });
      console.log('PASS ' + file.package + '/' + file.path + ' (' + file.replacements.length + ' edits)');
    } catch (error) {
      const problem = file.package + '/' + file.path + ': ' + error.message;
      errors.push(problem);
      console.error('BLOCKED ' + problem);
    }
  }
  if (errors.length) throw new Error(errors.length + ' of ' + manifest.files.length + ' patched files require review. No manifest was changed.');
  return { ...manifest, packages, files };
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = path.join(root, 'patches', 'gjc-sdk-lifecycle', 'manifest.json');
  const old = JSON.parse(await fs.readFile(file, 'utf8'));
  const next = await rebaseManifest(root, old, process.argv[2] ?? '');
  await applySdkLifecyclePatch(root, next);
  await fs.writeFile(file, JSON.stringify(next, null, 2) + '\n');
  console.log('Replayed all ' + next.files.length + ' files; full pre/post hashes verified.');
}
