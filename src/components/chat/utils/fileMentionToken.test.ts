import assert from 'node:assert/strict';
import test from 'node:test';

import { findFileMentionToken, isAbsolutePathReferenceToken } from './fileMentionToken';

test('absolute filesystem paths use the file picker without an @ prefix', () => {
  assert.deepEqual(findFileMentionToken('/mnt/cache/projects/', 20), {
    marker: 0, query: '/mnt/cache/projects/', kind: 'path',
  });
  const message = 'Check /mnt/cache/games/Proton';
  assert.deepEqual(findFileMentionToken(message, message.length), {
    marker: 6, query: '/mnt/cache/games/Proton', kind: 'path',
  });
  assert.deepEqual(findFileMentionToken('/run cat /tmp/file.txt', 22), {
    marker: 9, query: '/tmp/file.txt', kind: 'path',
  });
  assert.equal(isAbsolutePathReferenceToken('/mnt/cache/'), true);
  assert.equal(isAbsolutePathReferenceToken('/mnt/cache/file'), true);
});

test('single-segment slash commands, URLs and ordinary prose do not trigger path suggestions', () => {
  for (const value of ['/goal', '/run', '/future-command', '/goal set objective', 'https://example.com/a', 'hello@example.com', 'Check /tmp/file now']) {
    assert.equal(findFileMentionToken(value, value.length), null, value);
  }
  assert.equal(isAbsolutePathReferenceToken('/goal'), false);
  assert.equal(isAbsolutePathReferenceToken('/future-command'), false);
  assert.equal(isAbsolutePathReferenceToken('https://example.org/'), false);
});

test('@ references still work, and suggestions follow the caret rather than trailing text', () => {
  assert.deepEqual(findFileMentionToken('@src/components/App.tsx', 23), {
    marker: 0, query: 'src/components/App.tsx', kind: 'at',
  });
  assert.deepEqual(findFileMentionToken('@', 1), { marker: 0, query: '', kind: 'at' });
  const phrase = 'See /etc/hosts and continue';
  assert.deepEqual(findFileMentionToken(phrase, 'See /etc/hosts'.length), {
    marker: 4, query: '/etc/hosts', kind: 'path',
  });
});
