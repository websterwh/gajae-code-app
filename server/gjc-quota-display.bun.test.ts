import assert from 'node:assert/strict';
import test from 'node:test';

import { collapseUsageLimitsForDisplay, type UsageLimit, type UsageReport } from '@gajae-code/ai/usage';

import { prepareQuotaDisplayReport } from './gjc-quota-display.js';
import { normalizeQuotaWindows } from './gjc-provider-quota.js';

const now = Date.UTC(2026, 10, 30);
const bucket = (modelId: string, windowId: '5h' | '7d', remainingFraction: number): UsageLimit => ({
  id: `${modelId}:${windowId}`,
  label: modelId,
  scope: { provider: 'google-antigravity', modelId, windowId },
  window: {
    id: windowId, label: windowId,
    durationMs: windowId === '5h' ? 5 * 3_600_000 : 7 * 86_400_000,
    resetsAt: now + (windowId === '5h' ? 4 * 3_600_000 : 6 * 86_400_000),
  },
  amount: { unit: 'percent', remainingFraction },
});

function report(limits: UsageLimit[]): UsageReport {
  return { provider: 'google-antigravity', fetchedAt: now, limits };
}

test('deduplicates Antigravity pool members before the wire bound, with explicit reset periods', () => {
  const limits = [
    bucket('claude-sonnet', '5h', 1), bucket('claude-sonnet', '7d', .49),
    ...['gemini-pro', 'gemini-flash', 'gemini-argon'].flatMap(model => [bucket(model, '5h', .7), bucket(model, '7d', .67)]),
  ];
  const raw = report(limits);
  const windows = normalizeQuotaWindows(prepareQuotaDisplayReport(raw, collapseUsageLimitsForDisplay));
  assert.deepEqual(windows.map(window => [window.label, window.remainingPercent]), [
    ['Claude / GPT-OSS · 5-hour', 100], ['Claude / GPT-OSS · Weekly', 49],
    ['Gemini · 5-hour', 70], ['Gemini · Weekly', 67],
  ]);
  assert.equal(raw.limits.length, 8, 'the underlying credential report is unchanged');
  assert.ok(windows.every(window => window.resetAt));
});

test('a distinct Gemini Argon weekly quota stays separate and the tighter pool wins', () => {
  const windows = normalizeQuotaWindows(prepareQuotaDisplayReport(report([
    bucket('gemini-pro', '7d', .67),
    bucket('gemini-flash', '7d', .40),
    bucket('gemini-argon', '7d', .1),
  ]), collapseUsageLimitsForDisplay));
  assert.deepEqual(windows.map(window => [window.label, window.remainingPercent]), [
    ['Gemini · Weekly', 40], ['Gemini Argon · Weekly', 10],
  ]);
});

test('other providers are not collapsed or relabeled', () => {
  const raw: UsageReport = { provider: 'anthropic', fetchedAt: now, limits: [] };
  assert.equal(prepareQuotaDisplayReport(raw, () => { throw new Error('unexpected collapse'); }), raw);
});
