import assert from 'node:assert/strict';
import test from 'node:test';

import { estimateGjcContext } from '../list/gjc/gjc-context-preview.js';

const lines = (...entries: object[]) => [{ type: 'session' }, ...entries].map(entry => JSON.stringify(entry));

test('context follows the active branch and uses the latest reported usage, not lifetime usage', async () => {
  const result = await estimateGjcContext(lines(
    { type: 'message', id: 'a', parentId: null, message: { role: 'user', content: 'hello' } },
    { type: 'message', id: 'b', parentId: 'a', message: { role: 'assistant', usage: { totalTokens: 200 }, content: 'reply' } },
    { type: 'message', id: 'discarded', parentId: 'b', message: { role: 'assistant', usage: { totalTokens: 90_000 } } },
    { type: 'message', id: 'c', parentId: 'b', message: { role: 'user', content: 'abcd' } },
  ));
  assert.deepEqual(result, { tokens: 205 });
});

test('a compacted context ignores pre-compaction provider usage', async () => {
  const result = await estimateGjcContext(lines(
    { type: 'message', id: 'a', parentId: null, message: { role: 'assistant', usage: { totalTokens: 100_000 } } },
    { type: 'message', id: 'b', parentId: 'a', message: { role: 'user', content: 'abcd' } },
    { type: 'compaction', id: 'c', parentId: 'b', firstKeptEntryId: 'b', summary: 'abcd' },
  ));
  assert.deepEqual(result, { tokens: 10 });
  assert.equal(await estimateGjcContext(['invalid']), null);
});