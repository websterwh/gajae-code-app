import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { rebaseManifest, replayFile, reviewedPortEdits } from './rebase-sdk-lifecycle.mjs';

test('replay preserves unrelated changes and applies dependent edits in order', () => {
  assert.equal(replayFile('new prefix A B', [{ before: 'A', after: 'C' }, { before: 'C B', after: 'D' }]), 'new prefix D');
});

test('missing or ambiguous anchors fail closed', () => {
  assert.throws(() => replayFile('new code', [{ before: 'old', after: 'new' }]), /exactly one/u);
  assert.throws(() => replayFile('old old', [{ before: 'old', after: 'new' }]), /exactly one/u);
});


test('reviewed ports apply only to the exact previous patch and target SDK', () => {
  const file = { package: '@gajae-code/ai', path: 'src/stream.ts', beforeSha256: 'before', afterSha256: 'after' };
  const manifest = { packages: { '@gajae-code/coding-agent': '0.20.0' }, files: [file] };
  const replacements = [{ before: 'new anchor', after: 'ported edit' }];
  const port = { schemaVersion: 1, from: '0.20.0', to: '0.22.3', files: [{
    package: file.package, path: file.path, sourceBeforeSha256: 'before', sourceAfterSha256: 'after', replacements,
  }] };
  assert.deepEqual(reviewedPortEdits(manifest, '0.22.3', port).get(file.package + '/' + file.path)?.replacements, replacements);
  assert.throws(() => reviewedPortEdits(manifest, '0.22.4', port), /does not match/u);
  assert.throws(() => reviewedPortEdits({ ...manifest, files: [{ ...file, afterSha256: 'different' }] }, '0.22.3', port), /stale or invalid/u);
});

test('a reviewed replacement requires a removed old source, the exact target blob and a unique safe path', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'reviewed-sdk-port-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pkg = '@gajae-code/ai';
  const dir = path.join(root, 'node_modules', pkg);
  await fs.mkdir(path.join(dir, 'src/providers'), { recursive: true });
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: pkg, version: '0.22.4' }));
  const source = 'pristine ACP provider';
  const previous = { package: pkg, path: 'src/providers/old.ts', beforeSha256: 'before', afterSha256: 'after', replacements: [{ before: 'old', after: 'patched' }] };
  const manifest = { packages: { '@gajae-code/coding-agent': '0.22.3', [pkg]: '0.22.3' }, files: [previous] };
  const coding = path.join(root, 'node_modules', '@gajae-code/coding-agent');
  await fs.mkdir(coding, { recursive: true });
  await fs.writeFile(path.join(coding, 'package.json'), JSON.stringify({ name: '@gajae-code/coding-agent', version: '0.22.4' }));
  const targetPath = 'src/providers/acp.ts';
  const candidateBlobSha = createHash('sha1').update('blob ' + Buffer.byteLength(source) + '\0').update(source).digest('hex');
  const entry = { package: pkg, path: previous.path, sourceBeforeSha256: 'before', sourceAfterSha256: 'after', targetPath, candidateBlobSha, replacements: [{ before: source, after: 'patched ACP provider' }] };
  const port = { schemaVersion: 1, from: '0.22.3', to: '0.22.4', files: [entry] };
  await fs.writeFile(path.join(dir, targetPath), source);
  const next = await rebaseManifest(root, manifest, '0.22.4', port);
  assert.equal(next.files.length, 1);
  assert.equal(next.files[0].path, targetPath);
  assert.equal(next.files[0].afterSha256, createHash('sha256').update('patched ACP provider').digest('hex'));
  assert.equal(await fs.readFile(path.join(dir, targetPath), 'utf8'), source, 'review does not write candidate files');
  await fs.writeFile(path.join(dir, previous.path), '');
  await assert.rejects(rebaseManifest(root, manifest, '0.22.4', port), /require review/u);
  await fs.unlink(path.join(dir, previous.path));
  await fs.writeFile(path.join(dir, targetPath), source + ' changed');
  await assert.rejects(rebaseManifest(root, manifest, '0.22.4', port), /require review/u);
  assert.throws(() => reviewedPortEdits(manifest, '0.22.4', { ...port, files: [{ ...entry, targetPath: 'src/../escape.ts' }] }), /invalid/u);
  assert.throws(() => reviewedPortEdits({ ...manifest, files: [...manifest.files, { ...previous, path: targetPath }] }, '0.22.4', port), /invalid/u);
});
