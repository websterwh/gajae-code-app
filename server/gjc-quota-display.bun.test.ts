import assert from 'node:assert/strict';
import test from 'node:test';

import { collapseUsageLimitsForDisplay, type UsageLimit, type UsageReport } from '@gajae-code/ai/usage';

import { prepareQuotaDisplayReport, selectModelQuotaReport } from './gjc-quota-display.js';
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

test('model quota uses raw model scope, including separate Argon and unrelated exhausted pools', () => {
  const raw = report([
    bucket('claude-sonnet', '7d', 0), bucket('gemini-pro', '5h', 0),
    bucket('gemini-pro', '7d', .5), bucket('gemini-flash', '5h', .8), bucket('gemini-argon', '7d', 0),
  ]);
  const selected = selectModelQuotaReport(raw, 'google-antigravity/gemini-pro');
  assert.deepEqual(selected.limits.map(limit => limit.scope.modelId), ['gemini-pro', 'gemini-pro']);
  assert.equal(selected.limits[0]?.window?.resetsAt, raw.limits[1]?.window?.resetsAt);
  assert.equal(selectModelQuotaReport(raw, 'google-antigravity/unknown').limits.length, 0);
  assert.equal(raw.limits.length, 5);
});

test('Google model scopes are exact; unknown models do not borrow another model’s reset', () => {
  const raw: UsageReport = { provider: 'google', fetchedAt: now, limits: [
    { ...bucket('gemini-2.5-pro', '7d', 0), scope: { provider: 'google', modelId: 'gemini-2.5-pro' } },
    { ...bucket('gemini-2.5-flash', '7d', 1), scope: { provider: 'google', modelId: 'gemini-2.5-flash' } },
  ] };
  assert.equal(selectModelQuotaReport(raw, 'google/gemini-2.5-flash').limits[0]?.amount.remainingFraction, 1);
  assert.equal(selectModelQuotaReport(raw, 'google/gemini-unknown').limits.length, 0);
});

test('legacy quota labels and resets stay correct even with the SDK 0.22.4 generic collapse', () => {
  // Model the generic SDK collapse (no Google-specific classifier).
  const genericCollapse = (limits: readonly UsageLimit[]) => {
    const byKey = new Map<string, UsageLimit>();
    for (const limit of limits) {
      const key = JSON.stringify([limit.label, limit.scope.tier, limit.window?.id]);
      const old = byKey.get(key);
      if (!old || (limit.amount.remainingFraction ?? 0) < (old.amount.remainingFraction ?? 0)) byKey.set(key, limit);
    }
    return [...byKey.values()];
  };
  const raw = report([
    bucket('gemini-pro', '5h', .6), bucket('gemini-argon', '5h', .6),
    bucket('gemini-pro', '7d', .7), bucket('gemini-flash', '7d', .4), bucket('gemini-argon', '7d', .1),
    bucket('tab_completion', '5h', 0),
  ]);
  const before = JSON.stringify(raw);
  const projected = prepareQuotaDisplayReport(raw, genericCollapse);
  assert.deepEqual(normalizeQuotaWindows(projected).map(window => [window.label, window.remainingPercent]), [
    ['Gemini · 5-hour', 60], ['Gemini · Weekly', 40], ['Gemini Argon · Weekly', 10],
  ]);
  assert.equal(JSON.stringify(raw), before);
  assert.equal(selectModelQuotaReport(raw, 'agy/gemini-pro').limits.length, 0);
});

test('native ACP quota reports are not guessed from retired provider pool names', () => {
  const raw = { ...report([]), provider: 'agy' } as UsageReport;
  assert.equal(prepareQuotaDisplayReport(raw, () => { throw new Error('unexpected collapse'); }), raw);
});
