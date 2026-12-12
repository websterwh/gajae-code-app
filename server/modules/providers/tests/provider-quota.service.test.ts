/**
 * Transport behaviour of the quota read: it must not re-enter the worker for
 * every reader, an explicit refresh must bypass the memo, and a worker that is
 * not answering must degrade to "no rings" rather than to an error surface.
 */

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { providerQuotaService } from '@/modules/providers/services/provider-quota.service.js';
import { registerGjcRuntimeProviderQuotaLoader } from '@/shared/utils.js';

import type { ProviderQuotaSnapshot } from '../../../../shared/providerQuota.js';

const snapshot = (remainingPercent: number): ProviderQuotaSnapshot => ({
  providers: [{
    provider: 'anthropic',
    providerName: 'Claude',
    accounts: 1,
    windows: [{ id: '5h', label: '5 hour', remainingPercent }],
    status: 'ok',
    stale: false,
    fetchedAt: new Date(0).toISOString(),
  }],
  fetchedAt: new Date(0).toISOString(),
});

const remainingOf = (result: ProviderQuotaSnapshot) => result.providers[0]?.windows[0]?.remainingPercent;

afterEach(() => {
  providerQuotaService.resetProviderQuotaCache();
  registerGjcRuntimeProviderQuotaLoader(async () => ({ ok: true, result: snapshot(100) }));
});

test('concurrent readers share one worker round trip', async () => {
  let calls = 0;
  registerGjcRuntimeProviderQuotaLoader(async () => {
    calls += 1;
    await Promise.resolve();
    return { ok: true, result: snapshot(72) };
  });
  providerQuotaService.resetProviderQuotaCache();

  const results = await Promise.all([
    providerQuotaService.getProviderQuota(),
    providerQuotaService.getProviderQuota(),
    providerQuotaService.getProviderQuota(),
  ]);

  assert.equal(calls, 1, 'three tabs asking at once must not become three probes');
  assert.deepEqual(results.map(remainingOf), [72, 72, 72]);
});

test('a second read inside the memo window does not re-enter the worker', async () => {
  let calls = 0;
  registerGjcRuntimeProviderQuotaLoader(async () => {
    calls += 1;
    return { ok: true, result: snapshot(calls === 1 ? 72 : 10) };
  });
  providerQuotaService.resetProviderQuotaCache();

  assert.equal(remainingOf(await providerQuotaService.getProviderQuota()), 72);
  assert.equal(remainingOf(await providerQuotaService.getProviderQuota()), 72);
  assert.equal(calls, 1);
});

test('an explicit refresh bypasses the memo', async () => {
  let calls = 0;
  registerGjcRuntimeProviderQuotaLoader(async () => {
    calls += 1;
    return { ok: true, result: snapshot(calls === 1 ? 72 : 10) };
  });
  providerQuotaService.resetProviderQuotaCache();

  await providerQuotaService.getProviderQuota();
  assert.equal(remainingOf(await providerQuotaService.getProviderQuota({ refresh: true })), 10);
  assert.equal(calls, 2, 'connecting an account must be able to force a fresh read');
});

test('manual refresh behind a passive read reaches the worker once with refresh=true', async () => {
  const flags: Array<boolean | undefined> = [];
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  registerGjcRuntimeProviderQuotaLoader(async (refresh) => {
    flags.push(refresh);
    if (!refresh) await first;
    return { ok: true, result: snapshot(refresh ? 12 : 72) };
  });
  const passive = providerQuotaService.getProviderQuota();
  const forced = providerQuotaService.getProviderQuota({ refresh: true });
  const duplicate = providerQuotaService.getProviderQuota({ refresh: true });
  release();
  assert.equal(remainingOf(await passive), 72);
  assert.equal(remainingOf(await forced), 12);
  assert.equal(remainingOf(await duplicate), 12);
  assert.deepEqual(flags, [false, true]);
});

test('an unavailable worker degrades to an empty snapshot, not an error', async () => {
  registerGjcRuntimeProviderQuotaLoader(async () => { throw new Error('GJC worker is not running'); });
  providerQuotaService.resetProviderQuotaCache();

  const result = await providerQuotaService.getProviderQuota();

  assert.deepEqual(result.providers, [], 'an ambient indicator must not become an error banner');
});

test('a worker failure response keeps the previous reading rather than blanking it', async () => {
  registerGjcRuntimeProviderQuotaLoader(async () => ({ ok: true, result: snapshot(55) }));
  providerQuotaService.resetProviderQuotaCache();
  await providerQuotaService.getProviderQuota();

  registerGjcRuntimeProviderQuotaLoader(async () => ({ ok: false, error: { code: 'provider_quota_failed', message: 'Provider quota is unavailable.' } }));
  const result = await providerQuotaService.getProviderQuota({ refresh: true });

  assert.equal(remainingOf(result), 55);
});

test('an unusable worker payload is refused rather than surfaced', async () => {
  registerGjcRuntimeProviderQuotaLoader(async () => ({ ok: true, result: { providers: 'not-an-array' } }));
  providerQuotaService.resetProviderQuotaCache();

  assert.deepEqual((await providerQuotaService.getProviderQuota()).providers, []);
});

test('model quota never reuses the display memo or another model and propagates refresh failures', async () => {
  providerQuotaService.resetProviderQuotaCache();
  const requests: Array<[boolean | undefined, string | undefined]> = [];
  registerGjcRuntimeProviderQuotaLoader(async (refresh, model) => {
    requests.push([refresh, model]);
    if (model === 'google/unavailable') throw new Error('offline');
    return { ok: true, result: snapshot(model ? 10 : 80) };
  });
  await providerQuotaService.getProviderQuota();
  await providerQuotaService.getModelQuota('google/gemini-pro');
  await providerQuotaService.getModelQuota('google/gemini-flash');
  assert.deepEqual(requests, [[false, undefined], [true, 'google/gemini-pro'], [true, 'google/gemini-flash']]);
  await assert.rejects(providerQuotaService.getModelQuota('google/unavailable'), /offline/);
});


test('hover stays passive across tabs while only an explicit reload bypasses the provider cache', async () => {
  const originalNow = Date.now;
  let now = 100_000;
  Date.now = () => now;
  const requests: boolean[] = [];
  registerGjcRuntimeProviderQuotaLoader(async refresh => {
    requests.push(refresh === true);
    return { ok: true, result: snapshot(requests.length) };
  });
  try {
    assert.equal(remainingOf(await providerQuotaService.getProviderQuota()), 1);
    const results = await Promise.all(Array.from({ length: 20 }, () => providerQuotaService.getProviderQuota({ hover: true })));
    assert.deepEqual(results.map(remainingOf), Array(20).fill(1));
    assert.deepEqual(requests, [false], 'hover cannot bypass a fresh server memo');
    now += 30_000;
    assert.equal(remainingOf(await providerQuotaService.getProviderQuota({ hover: true })), 2);
    assert.deepEqual(requests, [false, false], 'a hover after memo expiry must use passive SDK cache reads');
    assert.equal(remainingOf(await providerQuotaService.getProviderQuota({ hover: true })), 2);
    now += 60_000;
    assert.equal(remainingOf(await providerQuotaService.getProviderQuota({ hover: true })), 3);
    assert.equal(remainingOf(await providerQuotaService.getProviderQuota({ refresh: true })), 4);
    assert.equal(remainingOf(await providerQuotaService.getProviderQuota({ hover: true })), 4);
    assert.deepEqual(requests, [false, false, false, true]);
  } finally {
    Date.now = originalNow;
  }
});

test('scoped reads coalesce independently and explicit refresh supersedes passive work', async () => {
  const calls: Array<[string | undefined, boolean | undefined]> = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  registerGjcRuntimeProviderQuotaLoader(async (refresh, _model, scope) => {
    calls.push([scope?.provider, refresh]);
    if (scope?.provider === 'anthropic' && !refresh) await blocked;
    return { ok: true, result: snapshot(refresh ? 11 : 70) };
  });
  const passive = providerQuotaService.getIndividualQuota('anthropic', false);
  const duplicate = providerQuotaService.getIndividualQuota('anthropic', false);
  const manual = providerQuotaService.getIndividualQuota('anthropic', true);
  const other = await providerQuotaService.getIndividualQuota('google', false);
  assert.equal(remainingOf(other), 70);
  release();
  assert.equal(remainingOf(await passive), 70);
  assert.equal(remainingOf(await duplicate), 70);
  assert.equal(remainingOf(await manual), 11);
  assert.equal(remainingOf(await providerQuotaService.getIndividualQuota('anthropic', false)), 11);
  assert.deepEqual(calls, [['anthropic', false], ['google', false], ['anthropic', true]]);
});

test('scoped transport failures retain last known quota as stale error', async () => {
  registerGjcRuntimeProviderQuotaLoader(async () => ({ ok: true, result: snapshot(43) }));
  await providerQuotaService.getIndividualQuota('anthropic', false);
  registerGjcRuntimeProviderQuotaLoader(async () => { throw new Error('offline'); });
  const result = await providerQuotaService.getIndividualQuota('anthropic', true);
  assert.equal(remainingOf(result), 43);
  assert.equal(result.providers[0]?.status, 'error');
  assert.equal(result.providers[0]?.stale, true);
  await assert.rejects(providerQuotaService.getIndividualQuota('google', true), /offline/);
});
