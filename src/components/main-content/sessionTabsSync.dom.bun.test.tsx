import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { syncSessionTabs } from './sessionTabsSync';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; localStorage.clear(); });

test('a failed tab load is retried on its own, with a time limit on each request', async () => {
  const signals: Array<AbortSignal | null | undefined> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    signals.push(init?.signal);
    if (signals.length === 1) throw new Error('network asleep');
    return new Response(JSON.stringify({ revision: 0, state: { tabs: [], closed: [] } }));
  }) as typeof fetch;
  await syncSessionTabs(true);
  assert.equal(signals.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 1_300));
  assert.equal(signals.length, 2);
  assert.ok(signals.every(Boolean));
});
