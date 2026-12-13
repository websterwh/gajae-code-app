import { create } from 'zustand';

import { isLocalNativeWorkspace } from '../utils/desktopWorkspaceBridge';

export type SessionTabStyle = 'compact' | 'browser';
type Preferences = { enabled: boolean; style: SessionTabStyle };
const key = 'session-tabs-appearance-v1';
const apiPath = '/api/desktop/ui-preferences';
const defaults: Preferences = { enabled: false, style: 'compact' };
let revision = 0;
let hydration: Promise<void> | null = null;
let persistQueue: Promise<void> = Promise.resolve();

function normalize(value: unknown): Preferences | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.enabled !== 'boolean') return null;
  if (candidate.style !== 'compact' && candidate.style !== 'browser') return null;
  return { enabled: candidate.enabled, style: candidate.style };
}

function read(): Preferences {
  try { return normalize(JSON.parse(localStorage.getItem(key) ?? 'null')) ?? defaults; }
  catch { return defaults; }
}

function persist(value: Preferences): Promise<void> {
  if (!isLocalNativeWorkspace()) return Promise.resolve();
  const body = JSON.stringify({ sessionTabs: value });
  persistQueue = persistQueue.catch(() => {}).then(async () => {
    const response = await fetch(apiPath, {
      method: 'PUT',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (!response.ok) throw new Error('desktop_ui_preferences_unavailable');
  }).catch(() => {});
  return persistQueue;
}

function save(value: Preferences): Preferences {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* optional browser cache */ }
  void persist(value);
  return value;
}

export const useSessionTabsPreferences = create<Preferences & {
  setEnabled: (enabled: boolean) => void;
  setStyle: (style: SessionTabStyle) => void;
}>()((set) => ({
  ...read(),
  setEnabled: (enabled) => {
    revision += 1;
    set((state) => save({ enabled, style: state.style }));
  },
  setStyle: (style) => {
    revision += 1;
    set((state) => save({ enabled: state.enabled, style }));
  },
}));

/** Hydrate the preference from stable local-runtime storage in standalone mode. */
export function hydrateSessionTabsPreferences(): Promise<void> {
  if (!isLocalNativeWorkspace()) return Promise.resolve();
  if (hydration) return hydration;
  const startingRevision = revision;
  hydration = (async () => {
    try {
      const response = await fetch(apiPath, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return;
      const payload = await response.json() as { sessionTabs?: unknown };
      if (revision !== startingRevision) return;
      const stored = normalize(payload.sessionTabs);
      if (stored) {
        try { localStorage.setItem(key, JSON.stringify(stored)); } catch { /* optional browser cache */ }
        useSessionTabsPreferences.setState(stored);
      } else {
        // First launch after upgrading: migrate the current origin's cached
        // choice into stable storage, or persist the default for later launches.
        await persist(useSessionTabsPreferences.getState());
      }
    } catch {
      // The UI remains usable with its local cache if the persistence API is
      // unavailable (e.g. a non-desktop development server).
    }
  })().finally(() => { hydration = null; });
  return hydration;
}
