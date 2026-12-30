import { useEffect } from 'react';

import type { ServerEvent } from '../../contexts/WebSocketContext';
import { useResumeSignal } from '../../hooks/useResumeSignal';
import { useSessionTabsPreferences } from '../../stores/useSessionTabsPreferences';
import { authenticatedFetch } from '../../utils/api';

import { restoreTabs, type SessionTab, type TabState } from './sessionTabsModel';
import { getSessionTabsSnapshot, subscribeSessionTabs, updateSessionTabs } from './sessionTabsStore';

const ENDPOINT = '/api/user/session-tabs';
const BASE_KEY = 'session-tabs-synced-v1';
const PUSH_DELAY_MS = 300;
// A request left hanging by a sleeping network would hold back every later sync.
const REQUEST_TIMEOUT_MS = 6_000;
const RETRY_DELAYS_MS = [1_000, 3_000, 8_000];
const DRAFT_PREFIX = 'draft-tab:';

type Synced = { revision: number; state: TabState };

/** Drafts live in one browser's composer storage, so they never leave it. */
const isDraft = (tab: SessionTab) => Boolean(tab.draftProjectId) || tab.id.startsWith(DRAFT_PREFIX);
export const shareableTabs = (state: TabState): TabState => ({
  tabs: state.tabs.filter((tab) => !isDraft(tab)).map(({ id, title, project, pinned }) => ({ id, title, project, pinned })),
  closed: state.closed.filter((id) => !id.startsWith(DRAFT_PREFIX)),
});
const same = (a: TabState, b: TabState) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Replays what changed here since `base` onto the server's tabs. Without a base
 * this browser is joining: both sets of tabs are kept, and nothing is closed.
 */
export function mergeTabs(base: TabState | null, local: TabState, remote: TabState): TabState {
  const before = new Map(base?.tabs.map((tab) => [tab.id, tab]));
  const mine = new Map(local.tabs.map((tab) => [tab.id, tab]));
  const kept = remote.tabs.filter((tab) => !before.has(tab.id) || mine.has(tab.id)).map((tab) => {
    const old = before.get(tab.id);
    const now = mine.get(tab.id);
    if (!old || !now) return tab;
    return {
      id: tab.id,
      title: now.title === old.title ? tab.title : now.title,
      project: now.project === old.project ? tab.project : now.project,
      pinned: now.pinned === old.pinned ? tab.pinned : now.pinned,
    };
  });
  const keptIds = new Set(kept.map((tab) => tab.id));
  const added = local.tabs.filter((tab) => !before.has(tab.id) && !keptIds.has(tab.id)
    && (base !== null || !remote.closed.includes(tab.id)));
  let tabs = [...kept, ...added];
  const oldOrder = [...before.keys()].filter((id) => mine.has(id));
  const newOrder = [...mine.keys()].filter((id) => before.has(id));
  if (oldOrder.join('\n') !== newOrder.join('\n')) {
    // Moved here: fill the places of tabs known here in this browser's order.
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));
    const order = local.tabs.flatMap((tab) => byId.get(tab.id) ?? []);
    tabs = tabs.map((tab) => mine.has(tab.id) ? order.shift()! : tab);
  }
  const open = new Set(tabs.map((tab) => tab.id));
  const closedHere = local.closed.filter((id) => !base?.closed.includes(id));
  return { tabs, closed: [...new Set([...remote.closed, ...closedHere])].filter((id) => !open.has(id)).slice(-300) };
}

function applyShared(state: TabState, shared: TabState): TabState {
  if (same(shareableTabs(state), shared)) return state;
  const tabs = [...shared.tabs];
  state.tabs.forEach((tab, index) => { if (isDraft(tab)) tabs.splice(index, 0, tab); });
  const drafts = state.closed.filter((id) => id.startsWith(DRAFT_PREFIX));
  return { tabs, closed: [...drafts, ...shared.closed].slice(-300) };
}

// Stored, so that changes made while offline still merge after a reload.
let memoryBase: Synced | null = null;
function readBase(): Synced | null {
  try {
    const value = JSON.parse(localStorage.getItem(BASE_KEY) ?? 'null') as Synced | null;
    return value && { revision: value.revision, state: restoreTabs(JSON.stringify(value.state)) };
  } catch { return memoryBase; }
}
function writeBase(value: Synced | null) {
  memoryBase = value;
  try {
    if (value) localStorage.setItem(BASE_KEY, JSON.stringify(value));
    else localStorage.removeItem(BASE_KEY);
  } catch { /* the copy in memory is enough for this page */ }
}

async function exchange(pull: boolean): Promise<void> {
  let fetchFirst = pull;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const base = readBase();
    const local = shareableTabs(getSessionTabsSnapshot());
    let response: Response;
    if (!base || fetchFirst) {
      response = await authenticatedFetch(ENDPOINT, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`Session tabs could not be loaded (${response.status}).`);
    } else {
      if (same(local, base.state)) return;
      response = await authenticatedFetch(ENDPOINT, {
        method: 'PUT', body: JSON.stringify({ revision: base.revision, state: local }), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.ok) {
        writeBase({ revision: (await response.json() as { revision: number }).revision, state: local });
        continue;
      }
      if (response.status !== 409) throw new Error(`Session tabs could not be saved (${response.status}).`);
    }
    fetchFirst = false;
    const answer = await response.json() as Synced;
    const remote = { revision: answer.revision, state: shareableTabs(restoreTabs(JSON.stringify(answer.state))) };
    const { enabled, sync } = useSessionTabsPreferences.getState();
    if (!enabled || !sync) return;
    const merged = mergeTabs(readBase()?.state ?? null, shareableTabs(getSessionTabsSnapshot()), remote.state);
    writeBase(remote);
    updateSessionTabs((state) => applyShared(state, merged));
  }
}

let running: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let queued: { pull: boolean } | null = null;
/** One exchange at a time; requests made meanwhile are folded into the next. */
export function syncSessionTabs(pull: boolean): Promise<void> {
  if (running) {
    queued = { pull: pull || queued?.pull === true };
    return running;
  }
  running = (async () => {
    queued = { pull };
    while (queued) {
      const next: { pull: boolean } = queued;
      queued = null;
      await exchange(next.pull);
    }
    failures = 0;
  })().catch((error: unknown) => {
    // Retry soon; after that the next change, reconnect or wake tries again.
    console.warn('[SessionTabs]', error);
    clearTimeout(retryTimer);
    const delay = RETRY_DELAYS_MS[failures++];
    if (delay !== undefined) retryTimer = setTimeout(() => { void syncSessionTabs(true); }, delay);
  }).finally(() => { running = null; });
  return running;
}

export function useSessionTabsSync(subscribe: (listener: (event: ServerEvent) => void) => () => void): void {
  const { enabled, sync } = useSessionTabsPreferences();
  const active = enabled && sync;

  // Turning sync back on joins again instead of replaying old closures.
  useEffect(() => { if (!sync) writeBase(null); }, [sync]);

  useEffect(() => {
    if (!active) return undefined;
    let timer: number | undefined;
    failures = 0;
    void syncSessionTabs(true);
    const stopTabs = subscribeSessionTabs(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void syncSessionTabs(false); }, PUSH_DELAY_MS);
    });
    const stopEvents = subscribe((event) => {
      const changed = event.kind === 'session_tabs_changed' && event.revision !== readBase()?.revision;
      if (changed || event.kind === 'websocket_reconnected') void syncSessionTabs(true);
    });
    return () => { window.clearTimeout(timer); clearTimeout(retryTimer); stopTabs(); stopEvents(); };
  }, [active, subscribe]);

  useResumeSignal(() => { if (active) void syncSessionTabs(true); });
}
