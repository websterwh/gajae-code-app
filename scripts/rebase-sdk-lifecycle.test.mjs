import assert from 'node:assert/strict';
import test from 'node:test';

import { replayFile } from './rebase-sdk-lifecycle.mjs';

test('replay preserves unrelated changes and applies dependent edits in order', () => {
  assert.equal(replayFile('new prefix A B', [{ before: 'A', after: 'C' }, { before: 'C B', after: 'D' }]), 'new prefix D');
});

test('missing or ambiguous anchors fail closed', () => {
  assert.throws(() => replayFile('new code', [{ before: 'old', after: 'new' }]), /exactly one/u);
  assert.throws(() => replayFile('old old', [{ before: 'old', after: 'new' }]), /exactly one/u);
});
