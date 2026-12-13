import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { splitBunTestCases } from './bun-test-shards.mjs';

test('SDK contract test shards preserve every named top-level case exactly once', () => {
  const source = readFileSync('server/gjc-sdk-contract.bun.test.ts', 'utf8');
  const patterns = splitBunTestCases(source);
  const declarations = [...source.matchAll(/^test\(\s*['"]((?:\\.|[^'"\\])*)['"]/gmu)];

  assert.equal(patterns.length, Math.ceil(declarations.length / 25));
  assert.equal(patterns.reduce((count, pattern) => count + (pattern.match(/\|/gu)?.length ?? 0) + 1, 0), declarations.length);
  assert.ok(patterns.at(-1).includes('starting a session leaves the user’s tool settings'));
});

test('SDK contract shard names decode JavaScript escapes before regex matching', () => {
  const patterns = splitBunTestCases([
    "test('a user\\u2019s session', () => {});",
    "test('an escaped \\'quote\\' and dot.', () => {});",
  ].join('\n'), 1);

  assert.equal(patterns.length, 2);
  assert.ok(patterns[0].includes('user’s session'));
  assert.ok(patterns[1].includes("escaped 'quote' and dot\\."));
});
