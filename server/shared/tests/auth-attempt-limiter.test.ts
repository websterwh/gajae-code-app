import assert from 'node:assert/strict';
import test from 'node:test';

import { createAuthAttemptLimiter } from '@/shared/auth-attempt-limiter.js';

test('limits attempts and admits a new window without evicting live addresses', () => {
  const allow = createAuthAttemptLimiter(100, 2, 2);
  assert.equal(allow('a', 0), true);
  assert.equal(allow('a', 1), true);
  assert.equal(allow('a', 2), false);
  assert.equal(allow('b', 3), true);
  assert.equal(allow('c', 4), false);
  assert.equal(allow('a', 5), false);
  assert.equal(allow('a', 100), true);
  assert.equal(allow('c', 101), false);
  assert.equal(allow('c', 200), true);
});
