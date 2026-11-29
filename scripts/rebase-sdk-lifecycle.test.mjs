import assert from 'node:assert/strict';
import test from 'node:test';

import { replayFile, reviewedPortEdits } from './rebase-sdk-lifecycle.mjs';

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
  assert.deepEqual(reviewedPortEdits(manifest, '0.22.3', port).get(file.package + '/' + file.path), replacements);
  assert.throws(() => reviewedPortEdits(manifest, '0.22.4', port), /does not match/u);
  assert.throws(() => reviewedPortEdits({ ...manifest, files: [{ ...file, afterSha256: 'different' }] }, '0.22.3', port), /stale or invalid/u);
});
