/**
 * Rendering contract for the sidebar quota row.
 *
 * These assertions are about what a person can actually see: the arc length is
 * the lowest remaining window, a provider that cannot report a quota gets no
 * indicator, one provider's failure never blanks its peers, and the footer does
 * not gain a section when there is nothing to show.
 */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInstance, type TFunction } from 'i18next';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import { fetchProviderQuota, fetchProgressiveQuota, PROVIDER_QUOTA_QUERY_KEY } from '../../../hooks/useProviderQuota';
import type { ProviderQuotaEntry, ProviderQuotaSnapshot } from '../../../../shared/providerQuota';
import english from '../../../i18n/locales/en/sidebar.json';

import SidebarFooter from './SidebarFooter';
import SidebarProviderQuota from './SidebarProviderQuota';

const NOW = Date.UTC(2026, 0, 2, 12, 0, 0);
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const originalFetch = globalThis.fetch;

const i18n = createInstance();
void i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['sidebar'],
  defaultNS: 'sidebar',
  resources: { en: { sidebar: english } },
  interpolation: { escapeValue: false },
});
const t = i18n.getFixedT(null, 'sidebar') as unknown as TFunction;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function entry(overrides: Partial<ProviderQuotaEntry> = {}): ProviderQuotaEntry {
  return {
    provider: 'anthropic',
    providerName: 'Claude',
    accounts: 1,
    windows: [
      { id: '5h', label: '5 hour', remainingPercent: 72, resetAt: iso(2 * 3_600_000 + 14 * 60_000) },
      { id: '7d', label: 'Weekly', remainingPercent: 41, resetAt: iso(50 * 3_600_000) },
    ],
    status: 'ok',
    stale: false,
    fetchedAt: iso(0),
    ...overrides,
  };
}

function stubQuota(providers: ProviderQuotaEntry[]) {
  const snapshot: ProviderQuotaSnapshot = { providers, fetchedAt: iso(0) };
  requestedUrls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    const url = new URL(String(input), 'https://test.invalid');
    const provider = url.searchParams.get('provider');
    const data = { ...snapshot, providers: provider ? providers.filter(p => p.provider === provider) : providers };
    return new Response(JSON.stringify({ success: true, data }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
}

const requestedUrls: string[] = [];

/** Never settles, so the first-fetch state can be observed deterministically. */
function stubPendingQuota() {
  globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof globalThis.fetch;
}

const providers = (children: ReactNode) => createElement(
  QueryClientProvider,
  { client: new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }) },
  createElement(I18nextProvider, { i18n }, children),
);

const renderRow = (collapsed = false) =>
  render(providers(createElement(SidebarProviderQuota, { collapsed, t })));

const row = () => screen.getByLabelText('Provider quota');
/** The provider marks carry their own `role="img"`, so count the rings themselves. */
const rings = () => row().querySelectorAll('[data-testid^="quota-ring-"]');
const arc = (provider: string) => document.querySelector(`[data-testid="quota-arc-${provider}"]`);
const track = (provider: string) => document.querySelector(`[data-testid="quota-track-${provider}"]`);
const remainingOf = (provider: string) => {
  const value = arc(provider)?.getAttribute('data-remaining');
  return value === null || value === undefined ? undefined : Number(value);
};

test('the ring arc is the lowest remaining window, not the first one', async () => {
  stubQuota([entry()]);
  renderRow();

  await waitFor(() => assert.equal(remainingOf('anthropic'), 41));
  const [drawn, circumference] = (arc('anthropic')?.getAttribute('stroke-dasharray') ?? '').split(' ').map(Number);
  assert.ok(drawn !== undefined && circumference !== undefined);
  assert.ok(Math.abs(drawn / circumference - 0.41) < 0.001, 'the arc length itself carries the meaning');
});

test('the compact indicator shows no percentage text', async () => {
  stubQuota([entry()]);
  renderRow();

  await waitFor(() => assert.ok(arc('anthropic')));
  assert.equal(/\d+%/.test(row().textContent ?? ''), false);
});

test('the accessible name still states the quota for assistive technology', async () => {
  stubQuota([entry()]);
  renderRow();

  await waitFor(() => assert.ok(screen.getByLabelText('Claude: 41% of quota left')));
});

test('a provider that reports no quota gets no indicator at all', async () => {
  stubQuota([
    entry({ provider: 'zai', providerName: 'Z.ai', status: 'unsupported', reason: 'usage_unsupported', windows: [] }),
    entry(),
  ]);
  renderRow();

  await waitFor(() => assert.equal(remainingOf('anthropic'), 41));
  assert.equal(screen.queryByLabelText('Z.ai'), null, 'an empty ring for a provider with nothing to report is noise');
  assert.equal(rings().length, 1);
});

test('when no provider reports quota, the row is not rendered', async () => {
  stubQuota([entry({ provider: 'zai', providerName: 'Z.ai', status: 'unsupported', reason: 'usage_unsupported', windows: [] })]);
  const view = renderRow();

  // The first-fetch placeholder goes away and nothing takes its place.
  await waitFor(() => assert.equal(requestedUrls.length, 2));
  await waitFor(() => assert.equal(view.container.innerHTML, ''));
});

test('a failed read draws a dashed track, so it cannot be read as a spent quota', async () => {
  stubQuota([entry({ status: 'error', reason: 'fetch_failed', windows: [] })]);
  renderRow();

  await waitFor(() => assert.ok(track('anthropic')));
  assert.equal(arc('anthropic'), null, 'a failed read must not draw a quota it does not have');
  assert.ok(track('anthropic')?.getAttribute('stroke-dasharray'));
});

test('a spent quota keeps a solid track, so it cannot be read as "no data"', async () => {
  stubQuota([entry({ windows: [{ id: '5h', label: '5 hour', remainingPercent: 0 }] })]);
  renderRow();

  await waitFor(() => assert.ok(track('anthropic')));
  assert.equal(remainingOf('anthropic'), 0, 'zero remaining is a reading, not a missing one');
  assert.equal(track('anthropic')?.getAttribute('stroke-dasharray'), null);
});

test('a provider needing re-authentication is marked, not drawn as low quota', async () => {
  stubQuota([entry({ status: 'reauth', reason: 'reauth_required' })]);
  renderRow();

  await waitFor(() => assert.ok(document.querySelector('[data-testid="quota-reauth-anthropic"]')));
  assert.equal(arc('anthropic'), null, 'reauth must not read as an almost-spent quota');
});

test('a failing provider does not blank the providers that succeeded', async () => {
  stubQuota([
    entry({ status: 'error', reason: 'fetch_failed', windows: [] }),
    entry({ provider: 'openai-codex', providerName: 'Codex', windows: [{ id: '5h', label: '5 hour', remainingPercent: 63 }] }),
  ]);
  renderRow();

  await waitFor(() => assert.equal(remainingOf('openai-codex'), 63));
  assert.equal(arc('anthropic'), null, 'the failed provider shows no arc');
  assert.equal(rings().length, 2, 'both providers keep their slot');
});

test('no connected provider renders no quota section at all', async () => {
  stubQuota([]);
  const view = renderRow();

  // Wait for the initial summary read before asserting that the loading
  // placeholder has disappeared; an empty provider list needs only one read.
  await waitFor(() => assert.equal(requestedUrls.length, 1));
  await waitFor(() => assert.equal(view.container.innerHTML, ''));
  assert.equal(screen.queryByLabelText('Provider quota'), null, 'an empty row must not reserve footer height');
});

test('the first fetch keeps a fixed-size placeholder so the footer cannot shift', async () => {
  stubPendingQuota();
  renderRow();

  const placeholder = await waitFor(() => {
    const element = document.querySelector('svg');
    assert.ok(element, 'the loading state holds the indicator size');
    return element;
  });
  assert.equal(placeholder.getAttribute('width'), '22');
  assert.equal(placeholder.querySelector('circle')?.getAttribute('stroke-width'), '2');
  assert.equal(placeholder.querySelector('[data-testid^="quota-arc"]'), null, 'loading draws no quota');
  assert.equal(document.querySelector('.animate-spin'), null, 'an ambient indicator must not animate while loading');
});

test('both sidebar states render every connected provider without clipping', async () => {
  const many = ['anthropic', 'openai-codex', 'zai', 'kimi-code', 'google', 'github-copilot']
    .map((provider, index) => entry({
      provider,
      providerName: provider,
      windows: [{ id: '5h', label: '5 hour', remainingPercent: 10 * (index + 1) }],
    }));
  stubQuota(many);

  const expanded = renderRow();
  await waitFor(() => assert.equal(rings().length, 6));
  assert.ok(row().className.includes('overflow-x-auto'), 'a long row scrolls instead of growing the footer');
  expanded.unmount();

  renderRow(true);
  await waitFor(() => assert.equal(rings().length, 6));
  assert.ok(row().className.includes('flex-col'), 'the collapsed rail stacks vertically');
  assert.ok(row().className.includes('overflow-y-auto'));
});

test('the footer reload refreshes workspaces and requests fresh quota despite a warm query cache', async () => {
  let reloads = 0;
  stubQuota([entry()]);
  render(providers(createElement(SidebarFooter, {
    currentVersion: '2.0.0',
    onOpenArchive: () => {},
    onRefresh: () => { reloads += 1; },
    isRefreshing: false,
    onShowSettings: () => {},
    t,
  })));
  await waitFor(() => assert.equal(remainingOf('anthropic'), 41));
  stubQuota([entry({ windows: [{ id: '5h', label: '5 hour', remainingPercent: 90 }] })]);
  fireEvent.click(screen.getByRole('button', { name: 'Reload workspaces and conversations · Provider quota' }));
  await waitFor(() => assert.equal(remainingOf('anthropic'), 90));
  assert.equal(reloads, 1);
  assert.deepEqual(requestedUrls.filter((url) => url.startsWith('/api/providers/quota')), ['/api/providers/quota?inventory=true', '/api/providers/quota?refresh=true&provider=anthropic']);
});

test('the footer still renders standalone, without the server-state provider', () => {
  const markup = renderToStaticMarkup(createElement(
    I18nextProvider,
    { i18n },
    createElement(SidebarFooter, {
      currentVersion: '2.0.0',
      onOpenArchive: () => {},
      onRefresh: () => {},
      isRefreshing: false,
      onShowSettings: () => {},
      t,
    }),
  ));

  assert.ok(markup.includes('Settings'), 'the Settings control is unaffected');
  assert.equal(markup.includes('Provider quota'), false, 'no server-state provider means no quota row');
});

test('the quota request uses the query spelling the backend accepts', async () => {
  stubQuota([entry()]);
  renderRow();
  await waitFor(() => assert.ok(arc('anthropic')));
  assert.deepEqual(requestedUrls, ['/api/providers/quota?inventory=true', '/api/providers/quota?provider=anthropic'], 'inventory precedes scoped usage');

  // The backend rejects anything but the literal `true`/`false` spelling, so a
  // refresh sent as `refresh=1` would 400 and leave the rings stale after a
  // sign-in.
  await fetchProviderQuota(true);
  assert.equal(requestedUrls.at(-1), '/api/providers/quota?refresh=true');
});

test('a render without the server-state provider omits the row rather than throwing', () => {
  const markup = renderToStaticMarkup(createElement(
    I18nextProvider,
    { i18n },
    createElement(SidebarProviderQuota, { t }),
  ));

  assert.equal(markup, '');
});

test('quota arc changes from green to yellow to red as remaining quota falls', async () => {
  stubQuota([
    entry({ provider: 'green', windows: [{ id: '5h', label: '5 hour', remainingPercent: 80 }] }),
    entry({ provider: 'yellow', windows: [{ id: '5h', label: '5 hour', remainingPercent: 40 }] }),
    entry({ provider: 'red', windows: [{ id: '5h', label: '5 hour', remainingPercent: 10 }] }),
  ]);
  renderRow();
  await waitFor(() => assert.ok(arc('green')));
  assert.ok(arc('green')?.classList.contains('stroke-green-500'));
  assert.ok(arc('yellow')?.classList.contains('stroke-yellow-500'));
  assert.ok(arc('red')?.classList.contains('stroke-red-500'));
});


test('short app switches do not recheck credentials, and five-minute-old quota refreshes passively', async () => {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    stubQuota([entry()]);
    renderRow();
    await waitFor(() => assert.equal(remainingOf('anthropic'), 41));
    stubQuota([entry({ windows: [{ id: '5h', label: '5 hour', remainingPercent: 84 }] })]);
    fireEvent(window, new Event('blur'));
    offset += 5_000;
    fireEvent(window, new Event('focus'));
    assert.deepEqual(requestedUrls, []);
    fireEvent(window, new Event('blur'));
    offset += 60_000;
    fireEvent(window, new Event('focus'));
    assert.deepEqual(requestedUrls, [], 'one-minute app switches must not force upstream credential checks');
    fireEvent(window, new Event('blur'));
    offset += 5 * 60_000;
    fireEvent(window, new Event('focus'));
    await waitFor(() => assert.equal(remainingOf('anthropic'), 84));
    assert.deepEqual(requestedUrls, ['/api/providers/quota?inventory=true', '/api/providers/quota?provider=anthropic'], 'refocus is passive, never ?refresh=true');
    fireEvent(window, new Event('blur'));
    offset += 5_000;
    fireEvent(window, new Event('focus'));
    assert.deepEqual(requestedUrls, ['/api/providers/quota?inventory=true', '/api/providers/quota?provider=anthropic']);
  } finally { Date.now = realNow; }
});

test('hidden tabs respect five-minute cache age, and unmount removes focus listeners', async () => {
  const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  let visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  try {
    stubQuota([entry()]);
    const view = renderRow();
    await waitFor(() => assert.equal(remainingOf('anthropic'), 41));
    stubQuota([entry({ windows: [{ id: '5h', label: '5 hour', remainingPercent: 19 }] })]);
    fireEvent(window, new Event('blur'));
    offset += 40_000;
    visibility = 'hidden';
    fireEvent(document, new Event('visibilitychange'));
    offset += 21_000;
    fireEvent(window, new Event('focus'));
    visibility = 'visible';
    fireEvent(document, new Event('visibilitychange'));
    assert.deepEqual(requestedUrls, [], 'brief tab switches cannot bypass provider TTL');
    fireEvent(window, new Event('blur'));
    visibility = 'hidden';
    fireEvent(document, new Event('visibilitychange'));
    offset += 5 * 60_000;
    visibility = 'visible';
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => assert.equal(remainingOf('anthropic'), 19));
    assert.deepEqual(requestedUrls, ['/api/providers/quota?inventory=true', '/api/providers/quota?provider=anthropic']);
    view.unmount();
    requestedUrls.length = 0;
    fireEvent(window, new Event('blur'));
    offset += 5 * 60_000;
    fireEvent(window, new Event('focus'));
    assert.deepEqual(requestedUrls, []);
  } finally {
    Date.now = realNow;
    if (original) Object.defineProperty(document, 'visibilityState', original);
    else Reflect.deleteProperty(document, 'visibilityState');
  }
});

test('hover respects the five-minute cache across all provider rings', async () => {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    const codex = entry({ provider: 'openai-codex', providerName: 'Codex' });
    stubQuota([entry(), codex]);
    renderRow();
    await waitFor(() => assert.equal(remainingOf('anthropic'), 41));
    stubQuota([entry({ windows: [{ id: '5h', label: '5 hour', remainingPercent: 82 }] }), codex]);
    const claudeRing = screen.getByTestId('quota-ring-anthropic');
    const codexRing = screen.getByTestId('quota-ring-openai-codex');
    for (let i = 0; i < 20; i++) {
      fireEvent.mouseEnter(claudeRing);
      fireEvent.mouseLeave(claudeRing);
    }
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.deepEqual(requestedUrls, []);
    fireEvent.mouseEnter(claudeRing);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.deepEqual(requestedUrls, [], 'hover with a fresh query cache does not request quota');
    offset += 5 * 60_000;
    fireEvent.mouseLeave(claudeRing);
    fireEvent.mouseEnter(claudeRing);
    await waitFor(() => assert.equal(remainingOf('anthropic'), 82), { timeout: 2000 });
    assert.deepEqual(requestedUrls, ['/api/providers/quota?inventory=true', '/api/providers/quota?provider=anthropic', '/api/providers/quota?provider=openai-codex']);
    fireEvent.mouseLeave(claudeRing);
    fireEvent.mouseEnter(codexRing);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(requestedUrls.length, 3);
    fireEvent.mouseLeave(codexRing);
    offset += 60_000;
    fireEvent.mouseEnter(codexRing);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(requestedUrls.length, 3, 'one-minute hover cannot trigger a second probe');
    fireEvent.mouseLeave(codexRing);
    offset += 5 * 60_000;
    fireEvent.mouseEnter(codexRing);
    await waitFor(() => assert.equal(requestedUrls.length, 6), { timeout: 2000 });
    assert.deepEqual(requestedUrls, Array.from({ length: 2 }, () => ['/api/providers/quota?inventory=true', '/api/providers/quota?provider=anthropic', '/api/providers/quota?provider=openai-codex']).flat());
  } finally {
    Date.now = realNow;
  }
});


test('progressive quota publishes healthy providers while another is pending, then retains stale data on failure', async () => {
  const client = new QueryClient();
  const healthy = entry({ provider: 'anthropic' });
  const slow = entry({ provider: 'openai-codex', providerName: 'Codex' });
  client.setQueryData(PROVIDER_QUOTA_QUERY_KEY, { providers: [slow], fetchedAt: iso(0) });
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const response = (providers: ProviderQuotaEntry[]) => new Response(JSON.stringify({ data: { providers, fetchedAt: iso(0) } }));
  globalThis.fetch = (async input => {
    const url = new URL(String(input), 'https://test.invalid');
    if (url.searchParams.has('inventory')) return response([healthy, slow].map(p => ({ ...p, windows: [], status: 'loading' })));
    return url.searchParams.get('provider') === 'anthropic' ? response([healthy]) : pending;
  }) as typeof fetch;
  const result = fetchProgressiveQuota(client);
  await waitFor(() => assert.equal(client.getQueryData<ProviderQuotaSnapshot>(PROVIDER_QUOTA_QUERY_KEY)?.providers[0]?.status, 'ok'));
  release(new Response('', { status: 503 }));
  const final = await result;
  assert.equal(final.providers[1]?.status, 'error');
  assert.equal(final.providers[1]?.stale, true);
  assert.deepEqual(final.providers[1]?.windows, slow.windows);
  client.clear();
});
