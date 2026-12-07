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
const PROVIDER_QUOTA_STALE_MS = 2 * 60_000;
/**
 * Background cadence while the row is mounted. With the runtime's own
 * per-credential TTL this is at most one provider request per five minutes, and
 * TanStack does not run it while the tab is hidden.
 */
const PROVIDER_QUOTA_REFETCH_MS = 5 * 60_000;
// Brief app/tab switches do not warrant a forced provider API request.
const MIN_FOCUS_AWAY_MS = 60_000;
// Coalesce foreground refreshes across mounted consumers and paired events.
export const QUOTA_AMBIENT_REFRESH_COOLDOWN_MS = 60_000;
const lastRefresh = new WeakMap<QueryClient, number>();

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export async function fetchProviderQuota(refresh = false, hover = false): Promise<ProviderQuotaSnapshot> {
  const response = await api.providerQuota({ refresh, hover });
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
const manualRefreshes = new WeakMap<QueryClient, Promise<ProviderQuotaSnapshot>>();

export function refreshProviderQuota(client: QueryClient): Promise<ProviderQuotaSnapshot> {
  const existing = manualRefreshes.get(client);
  if (existing) return existing;
  // A fresh TanStack cache entry or an already-running passive fetch must not
  // satisfy an explicit refresh. Keep the previous snapshot visible until the
  // forced request completes; the server coalesces any overlapping probes.
  lastRefresh.set(client, Date.now());
  const request = client.cancelQueries({ queryKey: PROVIDER_QUOTA_QUERY_KEY, exact: true })
    .then(() => client.fetchQuery({ queryKey: PROVIDER_QUOTA_QUERY_KEY, queryFn: () => fetchProviderQuota(true), staleTime: 0 }))
    .finally(() => {
      if (manualRefreshes.get(client) === request) manualRefreshes.delete(client);
    });
  manualRefreshes.set(client, request);
  return request;
}

/** A hover is ambient, never interrupts a running read, and shares one budget
 * across the entire row because the endpoint returns every provider. */
export function refreshProviderQuotaOnHover(client: QueryClient): void {
  if (document.visibilityState === 'hidden' || manualRefreshes.has(client)
    || client.isFetching({ queryKey: PROVIDER_QUOTA_QUERY_KEY, exact: true })) return;
  const now = Date.now();
  const previous = lastRefresh.get(client);
  if (previous !== undefined && now - previous < QUOTA_AMBIENT_REFRESH_COOLDOWN_MS) return;
  lastRefresh.set(client, now);
  void client.fetchQuery({ queryKey: PROVIDER_QUOTA_QUERY_KEY, queryFn: () => fetchProviderQuota(false, true), staleTime: 0, retry: false }).catch(() => undefined);
}

/**
 * Reads the normalized provider quota snapshot.
 *
 * Refresh triggers: mount, five-minute polling, and an explicit fresh provider
 * read on returning after at least one minute hidden or unfocused.
 * Concurrent readers share one query and foreground refreshes are rate limited.
 */
export function useProviderQuota() {
  const client = useQueryClient();

  const query = useQuery({
    queryKey: PROVIDER_QUOTA_QUERY_KEY,
    queryFn: () => fetchProviderQuota(),
    staleTime: PROVIDER_QUOTA_STALE_MS,
    gcTime: 10 * 60_000,
    // TanStack's default focus handler only refetches stale data and uses the
    // passive endpoint. The explicit listener below bypasses both caches.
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
      const previous = lastRefresh.get(client);
      if (previous !== undefined && now - previous < QUOTA_AMBIENT_REFRESH_COOLDOWN_MS) return;
      // An ambient event must never produce an unhandled rejection or toast.
      void refreshProviderQuota(client).catch(() => undefined);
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
