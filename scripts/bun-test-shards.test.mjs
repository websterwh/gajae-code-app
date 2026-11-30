import assert from 'node:assert/strict';
import test from 'node:test';

import { splitBunTests } from './bun-test-shards.mjs';

test('profiled Bun shards are deterministic, disjoint and exhaustive including newly added files', () => {
  const files = [
    'server/gjc-delegation-executor.bun.test.ts',
    'server/gjc-sdk-contract.bun.test.ts',
    'server/gjc-browser-backend.bun.test.ts',
    'server/new.bun.test.ts',
    'server/another.bun.test.ts',
  ];
  const shards = splitBunTests(files);
  assert.deepEqual(shards, splitBunTests([...files].reverse()));
  assert.deepEqual(shards.flat().sort(), [...files].sort());
  assert.equal(new Set(shards.flat()).size, files.length);
  assert.equal(shards.filter(s => s.includes(files[0]))[0].includes(files[1]), false);
});

test('empty and single file suites still have exhaustive partitions', () => {
  assert.deepEqual(splitBunTests([]), [[], []]);
  assert.deepEqual(splitBunTests(['new.bun.test.ts']), [['new.bun.test.ts'], []]);
});
