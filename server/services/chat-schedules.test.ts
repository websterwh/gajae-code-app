import assert from 'node:assert/strict';
import test from 'node:test';

import { providerQuotaService } from '../modules/providers/services/provider-quota.service.js';
import type { ProviderQuotaSnapshot } from '../../shared/providerQuota.js';

import { quotaAvailable, quotaResetAt } from './chat-schedules.js';

const now = Date.now();
const snapshot = (remaining: number, resets: number[]): ProviderQuotaSnapshot => ({ fetchedAt: new Date(now).toISOString(), providers: [{
  provider: 'google-antigravity', providerName: 'Antigravity', accounts: 2, status: 'ok', stale: false, fetchedAt: new Date(now).toISOString(),
  windows: resets.map((reset, i) => ({ id: `${i}`, label: `${i}`, remainingPercent: remaining, resetAt: new Date(reset).toISOString() })),
}] });

test('Google scheduled sends request the exact selected model and wait for all blocking windows', async t => {
  const models: string[] = [];
  t.mock.method(providerQuotaService, 'getModelQuota', async (model: string) => { models.push(model); return snapshot(0, [now + 60_000, now + 3600_000]); });
  assert.equal(await quotaResetAt('google-antigravity/gemini-pro'), now + 3600_000);
  assert.deepEqual(models, ['google-antigravity/gemini-pro']);
  assert.equal(await quotaAvailable({ model: 'google-antigravity/gemini-pro', dueAt: now - 1 }), false);
});

test('dispatch rechecks the selected model and accepts only fresh available quota', async t => {
  let result = snapshot(20, [now + 60_000]);
  const models: string[] = [];
  t.mock.method(providerQuotaService, 'getModelQuota', async (model: string) => { models.push(model); return result; });
  const schedule = { model: 'google-antigravity/claude-sonnet', dueAt: now - 1 };
  assert.equal(await quotaAvailable(schedule), true);
  assert.deepEqual(models, [schedule.model]);
  result.providers[0]!.stale = true;
  assert.equal(await quotaAvailable(schedule), false);
  result = snapshot(20, [now + 60_000]);
  assert.equal(await quotaAvailable({ ...schedule, dueAt: now + 1 }), false);
  delete result.providers[0]!.windows[0]!.remainingPercent;
  assert.equal(await quotaAvailable(schedule), false);
});

test('missing reset on an exhausted window cannot select another window’s reset', async t => {
  const result = snapshot(0, [now + 60_000, now + 3600_000]);
  delete result.providers[0]!.windows[1]!.resetAt;
  t.mock.method(providerQuotaService, 'getModelQuota', async () => result);
  assert.equal(await quotaResetAt('google-antigravity/gemini-pro'), null);
});
