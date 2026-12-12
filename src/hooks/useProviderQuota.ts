import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';

import { api } from '../utils/api';
import { parseProviderQuotaSnapshot, type ProviderQuotaSnapshot } from '../../shared/providerQuota';

export const PROVIDER_QUOTA_QUERY_KEY = ['provider-quota'] as const;

/**
 * How long a snapshot counts as current. The runtime caches each credential's
 * usage report for five minutes, so refetching more eagerly than this only
 * re-reads the same numbers back through the worker.
 */
const PROVIDER_QUOTA_STALE_MS = 5 * 60_000;
/**
 * Background cadence while the row is mounted. With the runtime's own
 * per-credential TTL this is at most one provider request per five minutes, and
 * TanStack does not run it while the tab is hidden.
 */
const PROVIDER_QUOTA_REFETCH_MS = 5 * 60_000;
// Brief app/tab switches do not warrant a forced provider API request.
const MIN_FOCUS_AWAY_MS = 60_000;
// Automatic foreground and hover reads share the runtime's five-minute TTL.
// Only explicit reloads / OAuth completion may bypass that TTL.
export const QUOTA_AMBIENT_REFRESH_COOLDOWN_MS = 5 * 60_000;
const lastRefresh = new WeakMap<QueryClient, number>();

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export async function fetchProviderQuota(refresh = false, hover = false, scope?: { inventory?: boolean; provider?: string }): Promise<ProviderQuotaSnapshot> {
  const response = await api.providerQuota({ refresh, hover, ...scope });
  if (!response.ok) throw new Error(`provider quota request failed: ${response.status}`);
  const payload = (await response.json().catch(() => null)) as unknown;
  const snapshot = parseProviderQuotaSnapshot(asRecord(payload)?.data ?? payload);
  if (!snapshot) throw new Error('provider quota response was not usable');
  return snapshot;
}

/**
 * Forces a fresh read past the server's request memo.
 *
 * Connecting or re-authenticating an account changes both the connected set
 * and the cached reports, and no window-focus event accompanies an in-app
 * dialog closing, so the surface that completes a sign-in says so explicitly.
 */
// Separate inventory from upstream usage. Publish each result as it settles.
const generations = new WeakMap<QueryClient, number>();
export async function fetchProgressiveQuota(client: QueryClient, refresh = false): Promise<ProviderQuotaSnapshot> {
  const generation = (generations.get(client) ?? 0) + 1;
  generations.set(client, generation);
  const inventory = await fetchProviderQuota(false, false, { inventory: true });
  const previous = client.getQueryData<ProviderQuotaSnapshot>(PROVIDER_QUOTA_QUERY_KEY);
  let snapshot = { ...inventory, providers: inventory.providers.map(entry => entry.status === 'loading' ? previous?.providers.find(old => old.provider === entry.provider) ?? entry : entry) };
  const publish = () => {
    if (generations.get(client) === generation) client.setQueryData(PROVIDER_QUOTA_QUERY_KEY, snapshot);
  };
  publish();
  await Promise.allSettled(inventory.providers.map(async entry => {
    try {
      const result = await fetchProviderQuota(refresh, false, { provider: entry.provider });
      if (generations.get(client) !== generation) return;
      const updated = result.providers.find(p => p.provider === entry.provider);
      if (!updated) throw new Error('Provider missing from quota response');
      snapshot = { ...snapshot, providers: snapshot.providers.map(p => p.provider === updated.provider ? updated : p) };
    } catch {
      if (generations.get(client) !== generation) return;
      snapshot = { ...snapshot, providers: snapshot.providers.map(p => p.provider === entry.provider
        ? { ...p, status: 'error', reason: 'fetch_failed', stale: true } : p) };
    }
    publish();
  }));
  return generations.get(client) === generation ? snapshot : client.getQueryData<ProviderQuotaSnapshot>(PROVIDER_QUOTA_QUERY_KEY) ?? snapshot;
}

const manualRefreshes = new WeakMap<QueryClient, Promise<ProviderQuotaSnapshot>>();

export function refreshProviderQuota(client: QueryClient): Promise<ProviderQuotaSnapshot> {
  const existing = manualRefreshes.get(client);
  if (existing) return existing;
  // A fresh TanStack cache entry or an already-running passive fetch must not
  // satisfy an explicit refresh. Keep the previous snapshot visible until the
  // forced request completes; the server coalesces any overlapping probes.
  lastRefresh.set(client, Date.now());
  generations.set(client, (generations.get(client) ?? 0) + 1);
  const request = client.cancelQueries({ queryKey: PROVIDER_QUOTA_QUERY_KEY, exact: true })
    .then(() => client.fetchQuery({ queryKey: PROVIDER_QUOTA_QUERY_KEY, queryFn: () => fetchProgressiveQuota(client, true), staleTime: 0 }))
    .finally(() => {
      if (manualRefreshes.get(client) === request) manualRefreshes.delete(client);
    });
  manualRefreshes.set(client, request);
  return request;
}

/** A hover or focus event may only request a passive (cache-respecting)
 * snapshot after the runtime's five-minute usage TTL. Query readers share
 * their most recent successful fetch time, not just event-local cooldowns. */
function ambientQuotaCanRefresh(client: QueryClient): boolean {
  if (document.visibilityState === 'hidden' || manualRefreshes.has(client)
    || client.isFetching({ queryKey: PROVIDER_QUOTA_QUERY_KEY, exact: true })) return false;
  const now = Date.now();
  const fetchedAt = client.getQueryState(PROVIDER_QUOTA_QUERY_KEY)?.dataUpdatedAt ?? 0;
  const lastAttempt = lastRefresh.get(client) ?? 0;
  return now - Math.max(fetchedAt, lastAttempt) >= QUOTA_AMBIENT_REFRESH_COOLDOWN_MS;
}

function refreshProviderQuotaAmbient(client: QueryClient): void {
  if (!ambientQuotaCanRefresh(client)) return;
  lastRefresh.set(client, Date.now());
  // A hover or browser refocus MUST NOT trigger checkCredentials(), which
  // bypasses the SDK cache and can hammer an upstream OAuth usage endpoint.
  void client.fetchQuery({ queryKey: PROVIDER_QUOTA_QUERY_KEY, queryFn: () => fetchProgressiveQuota(client), staleTime: 0, retry: false }).catch(() => undefined);
}

export function refreshProviderQuotaOnHover(client: QueryClient): void {
  refreshProviderQuotaAmbient(client);
}

/**
 * Reads the normalized provider quota snapshot.
 *
 * Refresh triggers: mount, five-minute passive polling, and a passive
 * read on returning after a minute away only if the last successful fetch
 * is five minutes old. Only a user reload / completed OAuth login forces a
 * provider credential check. Concurrent readers share the same query.
 */
export function useProviderQuota() {
  const client = useQueryClient();

  const query = useQuery({
    queryKey: PROVIDER_QUOTA_QUERY_KEY,
    queryFn: () => fetchProgressiveQuota(client),
    staleTime: PROVIDER_QUOTA_STALE_MS,
    gcTime: 10 * 60_000,
    // We own focus policy below; TanStack's separate focus refresh would
    // duplicate the same probe.
    refetchOnWindowFocus: false,
    refetchInterval: PROVIDER_QUOTA_REFETCH_MS,
    retry: 1,
  });

  const refresh = useCallback(() => refreshProviderQuota(client), [client]);
  const refreshOnHover = useCallback(() => refreshProviderQuotaOnHover(client), [client]);

  useEffect(() => {
    let awaySince: number | null = document.visibilityState === 'hidden' ? Date.now() : null;
    const onAway = () => {
      // Blur and visibilitychange can describe the same departure. Keep the
      // earliest timestamp rather than restarting the clock on each event.
      awaySince ??= Date.now();
    };
    const onRefocus = () => {
      if (document.visibilityState === 'hidden' || awaySince === null) return;
      const now = Date.now();
      const elapsed = now - awaySince;
      awaySince = null;
      if (elapsed < MIN_FOCUS_AWAY_MS) return;
      refreshProviderQuotaAmbient(client);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onAway();
      else onRefocus();
    };
    window.addEventListener('blur', onAway);
    window.addEventListener('focus', onRefocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', onAway);
      window.removeEventListener('focus', onRefocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [client]);

  return {
    providers: query.data?.providers ?? [],
    isLoading: query.isPending,
    isFetching: query.isFetching,
    hasFailed: query.isError,
    refresh,
    refreshOnHover,
  };
}
