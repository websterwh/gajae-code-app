import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { hydrateSessionTabsPreferences, useSessionTabsPreferences } from './useSessionTabsPreferences';

const originalFetch = globalThis.fetch;
const state = () => useSessionTabsPreferences.getState();
const setLocalMode = (enabled: boolean) => Object.defineProperty(window, '__GAJAE_LOCAL_NATIVE__', { value: enabled, configurable: true });

afterEach(() => {
  globalThis.fetch = originalFetch;
  localStorage.clear();
  useSessionTabsPreferences.setState({ enabled: false, style: 'compact' });
  delete (window as Window & { __GAJAE_LOCAL_NATIVE__?: boolean }).__GAJAE_LOCAL_NATIVE__;
});

test('standalone preferences hydrate from the stable local runtime instead of the ephemeral webview origin', async () => {
  setLocalMode(true);
  let requested = '';
  globalThis.fetch = (async (input, init) => {
    requested = String(input);
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.cache, 'no-store');
    return new Response(JSON.stringify({ sessionTabs: { enabled: true, style: 'browser' } }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  await hydrateSessionTabsPreferences();
  assert.equal(requested, '/api/desktop/ui-preferences');
  assert.deepEqual({ enabled: state().enabled, style: state().style }, { enabled: true, style: 'browser' });
  assert.deepEqual(JSON.parse(localStorage.getItem('session-tabs-appearance-v1') ?? 'null'), { enabled: true, style: 'browser' });
});

test('standalone preference changes are serialized and persist the complete value', async () => {
  setLocalMode(true);
  const writes: unknown[] = [];
  globalThis.fetch = (async (_input, init) => {
    if (init?.method === 'PUT') writes.push(JSON.parse(String(init.body)));
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  state().setEnabled(true);
  state().setStyle('browser');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(writes, [
    { sessionTabs: { enabled: true, style: 'compact' } },
    { sessionTabs: { enabled: true, style: 'browser' } },
  ]);
});

test('remote web mode keeps its stable-origin localStorage behavior and does not call the desktop API', async () => {
  setLocalMode(false);
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new Error('unexpected_fetch'); }) as typeof fetch;

  state().setEnabled(true);
  await hydrateSessionTabsPreferences();
  assert.equal(calls, 0);
  assert.equal(localStorage.getItem('session-tabs-appearance-v1'), JSON.stringify({ enabled: true, style: 'compact' }));
});
