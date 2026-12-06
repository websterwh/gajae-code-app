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

export function reviewedPortEdits(manifest, version, port) {
  const edits = new Map();
  if (!port) return edits;
  const oldVersion = manifest.packages['@gajae-code/coding-agent'];
  if (port.schemaVersion !== 1 || port.from !== oldVersion || port.to !== version || !Array.isArray(port.files)) {
    throw new Error('Reviewed SDK port does not match the current and candidate versions.');
  }
  const targets = new Set(manifest.files.map(file => file.package + '/' + file.path));
  for (const file of port.files) {
    const key = file.package + '/' + file.path;
    const old = manifest.files.find((item) => item.package === file.package && item.path === file.path);
    if (!old || edits.has(key) || file.sourceBeforeSha256 !== old.beforeSha256 || file.sourceAfterSha256 !== old.afterSha256
      || !Array.isArray(file.replacements) || !file.replacements.length) {
      throw new Error('Reviewed SDK port is stale or invalid: ' + key);
    }
    const targetPath = file.targetPath ?? file.path;
    if (targetPath !== file.path) {
      const target = file.package + '/' + targetPath;
      // A reviewed replacement is explicit, version-bound, same-package,
      // collision-free and pinned to a pristine upstream Git blob.
      if (!/^src\/(?:[\w.-]+\/)*[\w.-]+\.ts$/u.test(targetPath)
        || targetPath.split('/').some(part => part === '.' || part === '..')
        || targets.has(target) || !/^[a-f0-9]{40}$/u.test(file.candidateBlobSha ?? '')) {
        throw new Error('Reviewed SDK replacement target is invalid: ' + target);
      }
      targets.add(target);
    } else if (file.candidateBlobSha !== undefined) {
      throw new Error('Reviewed SDK replacement digest requires a changed target: ' + key);
    }
    edits.set(key, { replacements: file.replacements, targetPath, candidateBlobSha: file.candidateBlobSha });
  }
  return edits;
}

export async function rebaseManifest(root, manifest, version, port) {
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error('Expected an exact stable SDK version.');
  const packages = {};
  const errors = [];
  const reviewed = reviewedPortEdits(manifest, version, port);
  for (const name of Object.keys(manifest.packages)) {
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
    if (pkg.name !== name || pkg.version !== version) throw new Error(name + ': expected ' + version + ', got ' + pkg.version);
    packages[name] = pkg.version;
  }
  const files = [];
  for (const file of manifest.files) {
    try {
      const key = file.package + '/' + file.path;
      const review = reviewed.get(key);
      const targetPath = review?.targetPath ?? file.path;
      const filename = path.join(root, 'node_modules', file.package, targetPath);
      if (targetPath !== file.path) {
        // Replacement is for a genuinely removed source, not a way to omit an
        // existing patch. Reject any old file, even if it is empty.
        const oldFile = path.join(root, 'node_modules', file.package, file.path);
        const exists = await fs.lstat(oldFile).then(() => true, error => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        if (exists) throw new Error('reviewed replacement requires the previous source to be removed');
      }
      const source = await fs.readFile(filename, 'utf8');
      // Replaying already patched code can conceal a bad input; use npm ci
      // --ignore-scripts to obtain the published, unmodified source.
      if (sha(source) === file.afterSha256) throw new Error('input is already patched');
      if (review?.candidateBlobSha) {
        const blob = createHash('sha1').update('blob ' + Buffer.byteLength(source) + '\0').update(source).digest('hex');
        if (blob !== review.candidateBlobSha) throw new Error('replacement source differs from reviewed upstream blob');
      }
      const replacements = review?.replacements ?? file.replacements;
      const next = replayFile(source, replacements);
      files.push({ ...file, path: targetPath, replacements, beforeSha256: sha(source), afterSha256: sha(next) });
      console.log('PASS ' + key + (targetPath === file.path ? '' : ' -> ' + targetPath) + ' (' + replacements.length + ' edits' + (review ? ', reviewed port' : '') + ')');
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
  const version = process.argv[2] ?? '';
  const from = old.packages['@gajae-code/coding-agent'];
  if (!/^\d+\.\d+\.\d+$/u.test(from) || !/^\d+\.\d+\.\d+$/u.test(version)) throw new Error('Expected exact stable SDK versions.');
  const portFile = path.join(path.dirname(file), 'ports', from + '-' + version + '.json');
  const port = await fs.readFile(portFile, 'utf8').then(JSON.parse).catch((error) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  const next = await rebaseManifest(root, old, version, port);
  await applySdkLifecyclePatch(root, next);
  await fs.writeFile(file, JSON.stringify(next, null, 2) + '\n');
  console.log('Replayed all ' + next.files.length + ' files; full pre/post hashes verified.');
}
