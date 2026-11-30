/** Browser navigation only: these helpers never send a runtime command. */
export type SessionTab = { id: string; title: string; project: string; pinned: boolean; draftProjectId?: string };
export type TabState = { tabs: SessionTab[]; closed: string[] };
export const emptyTabs: TabState = { tabs: [], closed: [] };
export function openTab(state: TabState, tab: SessionTab): TabState {
  const old = state.tabs.find((entry) => entry.id === tab.id);
  const closed = state.closed.filter((id) => id !== tab.id);
  if (old && old.title === tab.title && old.project === tab.project && old.draftProjectId === tab.draftProjectId && closed.length === state.closed.length) return state;
  return { tabs: old ? state.tabs.map((entry) => entry.id === tab.id ? { ...tab, pinned: old.pinned } : entry) : [...state.tabs, tab], closed };
}
/** Update the cached label without reopening a tab the user has closed. */
export function renameTab(state: TabState, id: string, title: string): TabState {
  if (!state.tabs.some((tab) => tab.id === id && tab.title !== title)) return state;
  return { ...state, tabs: state.tabs.map((tab) => tab.id === id ? { ...tab, title } : tab) };
}
export function closeTabs(state: TabState, ids: readonly string[]): TabState {
  return { tabs: state.tabs.filter((tab) => !ids.includes(tab.id)), closed: [...new Set([...state.closed, ...ids])].slice(-300) };
}
/** Close only inactive, unpinned drafts known to contain no unsent data. */
export function closeEmptyDraftTabs(state: TabState, activeId: string | null, emptiness: ReadonlyMap<string, boolean | undefined>, promotingId?: string): TabState {
  const ids = state.tabs.filter(tab => tab.draftProjectId && !tab.pinned && tab.id !== activeId && tab.id !== promotingId && emptiness.get(tab.id) === true).map(tab => tab.id);
  return ids.length ? closeTabs(state, ids) : state;
}
/** Find the insertion target once the pointer crosses a neighboring tab's midpoint. */
export function tabDropTarget(rows: readonly { id: string; midpoint: number }[], source: string, x: number): string | null {
  const index = rows.findIndex((row) => row.id === source);
  if (index < 0) return null;
  let target: string | null = null;
  for (let i = index + 1; i < rows.length; i += 1) {
    if (x >= rows[i].midpoint) target = rows[i].id;
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    if (x <= rows[i].midpoint) target = rows[i].id;
  }
  return target;
}
export function moveTab(state: TabState, from: string, to: string): TabState {
  const a = state.tabs.findIndex((tab) => tab.id === from);
  const b = state.tabs.findIndex((tab) => tab.id === to);
  if (a < 0 || b < 0 || a === b) return state;
  const tabs = [...state.tabs];
  const [entry] = tabs.splice(a, 1);
  tabs.splice(b, 0, entry);
  return { ...state, tabs };
}
export function togglePin(state: TabState, id: string): TabState {
  return { ...state, tabs: state.tabs.map((tab) => tab.id === id ? { ...tab, pinned: !tab.pinned } : tab) };
}
export function restoreTabs(raw: string | null): TabState {
  try {
    const parsed = JSON.parse(raw ?? '{}');
    const tabs: SessionTab[] = [];
    if (Array.isArray(parsed.tabs)) for (const value of parsed.tabs) {
      if (typeof value?.id !== 'string' || !value.id || tabs.some((tab) => tab.id === value.id)) continue;
      tabs.push({ id: value.id, title: typeof value.title === 'string' ? value.title : value.id, project: typeof value.project === 'string' ? value.project : '', pinned: value.pinned === true, ...(typeof value.draftProjectId === 'string' ? { draftProjectId: value.draftProjectId } : {}) });
    }
    return { tabs, closed: Array.isArray(parsed.closed) ? parsed.closed.filter((id: unknown): id is string => typeof id === 'string').slice(-300) : [] };
  } catch { return emptyTabs; }
}

/** A draft is navigation and composer storage only, not a backend session. */
export function promoteDraftTab(state: TabState, draftId: string, session: SessionTab): TabState {
  const draft = state.tabs.find((tab) => tab.id === draftId);
  if (!draft) return openTab(state, session);
  return {
    tabs: state.tabs.filter((tab) => tab.id !== session.id).map((tab) => tab.id === draftId ? { ...session, pinned: draft.pinned } : tab),
    closed: state.closed.filter((id) => id !== session.id),
  };
}
