import assert from 'node:assert/strict';
import test from 'node:test';

import type { UsageLimit, UsageReport } from '@gajae-code/ai/usage';

import { selectModelQuotaReport } from './gjc-quota-display.js';

const now = Date.UTC(2026, 10, 30);
const bucket = (modelId: string, windowId: '5h' | '7d', remainingFraction: number): UsageLimit => ({
  id: `${modelId}:${windowId}`,
  label: modelId,
  scope: { provider: 'google', modelId, windowId },
  window: {
    id: windowId, label: windowId,
    durationMs: windowId === '5h' ? 5 * 3_600_000 : 7 * 86_400_000,
    resetsAt: now + (windowId === '5h' ? 4 * 3_600_000 : 6 * 86_400_000),
  },
  amount: { unit: 'percent', remainingFraction },
});

function report(provider: string, limits: UsageLimit[]): UsageReport {
  return { provider, fetchedAt: now, limits };
}

test('model quota uses raw model scope, including an unrelated exhausted pool', () => {
  const raw = report('google', [
    bucket('gemini-2.5-pro', '7d', 0), bucket('gemini-2.5-flash', '5h', 0),
    bucket('gemini-2.5-flash', '7d', .5), bucket('gemini-2.5-pro', '5h', .8),
  ]);
  const selected = selectModelQuotaReport(raw, 'google/gemini-2.5-flash');
  assert.deepEqual(selected.limits.map(limit => limit.scope.modelId), ['gemini-2.5-flash', 'gemini-2.5-flash']);
  assert.equal(selectModelQuotaReport(raw, 'google/unknown').limits.length, 0);
  assert.equal(raw.limits.length, 4);
});

test('Google model scopes are exact; unknown models do not borrow another model’s reset', () => {
  const raw: UsageReport = { provider: 'google', fetchedAt: now, limits: [
    { ...bucket('gemini-2.5-pro', '7d', 0), scope: { provider: 'google', modelId: 'gemini-2.5-pro' } },
    { ...bucket('gemini-2.5-flash', '7d', 1), scope: { provider: 'google', modelId: 'gemini-2.5-flash' } },
  ] };
  assert.equal(selectModelQuotaReport(raw, 'google/gemini-2.5-flash').limits[0]?.amount.remainingFraction, 1);
  assert.equal(selectModelQuotaReport(raw, 'google/gemini-unknown').limits.length, 0);
});

test('a provider mismatch between the report and the qualified model returns no limits', () => {
  const raw = report('anthropic', [{ ...bucket('claude-sonnet', '5h', .5), scope: { provider: 'anthropic' } }]);
  assert.equal(selectModelQuotaReport(raw, 'agy/claude-sonnet').limits.length, 0);
});
