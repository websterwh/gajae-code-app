import { emptyTabs, restoreTabs, type TabState } from './sessionTabsModel';

export const SESSION_TABS_KEY = 'session-tabs-v1';
let cachedRaw: string | null | undefined;
let cachedState = emptyTabs;
let unavailable = false;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };

export function getSessionTabsSnapshot(): TabState {
  if (unavailable) return cachedState;
  try {
    const raw = localStorage.getItem(SESSION_TABS_KEY);
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      cachedState = restoreTabs(raw);
    }
  } catch { unavailable = true; }
  return cachedState;
}

function write(state: TabState) {
  cachedState = state;
  cachedRaw = JSON.stringify(state);
  try { localStorage.setItem(SESSION_TABS_KEY, cachedRaw); unavailable = false; }
  catch { unavailable = true; } // Still usable when browser storage is blocked.
  emit();
}

function migrateLegacyTabs() {
  try {
    const raw = sessionStorage.getItem(SESSION_TABS_KEY);
    if (raw === null) return;
    const shared = getSessionTabsSnapshot();
    const legacy = restoreTabs(raw);
    const migrated = cachedRaw === null ? legacy : {
      tabs: [...shared.tabs, ...legacy.tabs.filter(tab => !shared.tabs.some(current => current.id === tab.id) && !shared.closed.includes(tab.id))],
      closed: shared.closed,
    };
    write(migrated);
    if (!unavailable) sessionStorage.removeItem(SESSION_TABS_KEY);
  } catch { /* optional migration */ }
}

function onStorage(event: StorageEvent) {
  if (event.key !== SESSION_TABS_KEY && event.key !== null) return;
  if (event.storageArea && event.storageArea !== localStorage) return;
  unavailable = false;
  cachedRaw = undefined;
  emit();
}

export function subscribeSessionTabs(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  migrateLegacyTabs();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

/** Read shared storage at mutation time, even before another tab's event arrives.
 * Only tab membership/order/labels are shared; navigation stays in each window. */
export function updateSessionTabs(update: (state: TabState) => TabState) {
  const current = getSessionTabsSnapshot();
  const next = update(current);
  if (next !== current) write(next);
}
