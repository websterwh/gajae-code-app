import assert from 'node:assert/strict';
import test from 'node:test';

import { quotaResetAt } from './chat-schedules.js';

test('ambiguous model-specific quota pools cannot authorize a provider-wide schedule', async () => {
  assert.equal(await quotaResetAt('google-antigravity/gemini-flash'), null);
  assert.equal(await quotaResetAt('google/gemini-pro'), null);
});
