import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { Project, ProjectSession } from '../../types/app';
import { useRenameSession } from '../../hooks/useRenameSession';
import type { SessionActivityMap } from '../../hooks/useSessionProtection';
import { randomUUID } from '../../utils/uuid';
import { useSessionTabsPreferences, type SessionTabStyle } from '../../stores/useSessionTabsPreferences';
import { useQuickChatStore } from '../../stores/useQuickChatStore';
import { useSessionStatusResolver } from '../sidebar/hooks/useSessionStatusResolver';
import type { SessionStatus } from '../../stores/sessionStatusModel';

import { closeEmptyDraftTabs, closeTabs, emptyTabs, moveTab, openTab, promoteDraftTab, renameTab, restoreTabs, togglePin, type SessionTab } from './sessionTabsModel';

type VisibleTab = SessionTab & { status: SessionStatus };
type TabsContext = {
  visible: boolean; style: SessionTabStyle; activeId: string | null; tabs: VisibleTab[]; background: VisibleTab[];
  select: (id: string) => void; close: (ids: string[]) => void; pin: (id: string) => void;
  move: (from: string, to: string) => void; newSession: () => void;
  rename: (id: string, title: string) => Promise<void>;
  reportDraft: (id: string, empty: boolean | undefined) => void;
};
const Context = createContext<TabsContext | null>(null);
export const useSessionTabs = () => useContext(Context);
const key = 'session-tabs-v1';
function initial() {
  try { return restoreTabs(sessionStorage.getItem(key)); } catch { return emptyTabs; }
}
function describe(session: ProjectSession, project: Project): SessionTab {
  return { id: session.id, title: session.summary || session.name || session.title || 'New session', project: project.displayName, pinned: false };
}
type Props = {
  children: ReactNode; projects: Project[]; project: Project | null; session: ProjectSession | null;
  activeId: string | null; processing: SessionActivityMap; available: boolean;
  navigate: (id: string) => void; newSession: () => void;
  openDraft?: (project: Project, id: string) => void;
  draftId?: string | null;
  promotedDraft?: { draftId: string; sessionId: string } | null;
};
export function SessionTabsProvider({ children, projects, project, session, activeId, processing, available, navigate, newSession, openDraft, draftId, promotedDraft }: Props) {
  const { enabled, style } = useSessionTabsPreferences();
  const renameSession = useRenameSession();
  const quickChat = useQuickChatStore((state) => state.quickChat);
  const visible = enabled && available && Boolean(project) && !quickChat;
  const [state, setState] = useState(initial);
  const draftEmptiness = useRef(new Map<string, boolean | undefined>());
  const reportDraft = useCallback((id: string, empty: boolean | undefined) => {
    draftEmptiness.current.set(id, empty);
  }, []);
  const getStatus = useSessionStatusResolver(processing, activeId);
  const lookup = useMemo(() => {
    const result = new Map<string, SessionTab>();
    for (const item of projects) for (const entry of item.sessions ?? []) result.set(entry.id, describe(entry, item));
    if (project && session && (!activeId || session.id === activeId)) result.set(session.id, describe(session, project));
    return result;
  }, [projects, project, session, activeId]);
  const selected = activeId ? lookup.get(activeId) : undefined;
  const draftProjectId = draftId === activeId ? project?.projectId : undefined;
  const draftProjectName = draftId === activeId ? project?.displayName : undefined;
  const selectedTitle = selected?.title;
  const selectedProject = selected?.project;
  // Only navigation to a different route opens a closed tab again. Closing
  // the active tab must not reopen it while the old route is still committed.
  useEffect(() => {
    if (!visible || !activeId) return;
    setState((current) => {
      if (promotedDraft?.sessionId === activeId && current.tabs.some((tab) => tab.id === promotedDraft.draftId)) {
        return promoteDraftTab(current, promotedDraft.draftId, { id: activeId, title: selectedTitle || 'New session', project: selectedProject || '', pinned: false });
      }
      if (draftId === activeId && draftProjectId) {
        if (current.tabs.some((tab) => tab.id === activeId)) return current;
        return openTab(current, { id: activeId, title: 'New session', project: draftProjectName || '', pinned: false, draftProjectId });
      }
      const previous = current.tabs.find((tab) => tab.id === activeId);
      return openTab(current, { id: activeId, title: selectedTitle || previous?.title || activeId, project: selectedProject || previous?.project || '', pinned: false });
    });
    // Metadata is refreshed from the live projects when rendering below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, activeId, draftId, draftProjectId, promotedDraft]);
  useEffect(() => {
    // Cleanup still runs with the strip disabled or no project selected.
    // Mode changes can leave the last draft without a replacement active tab.
    // The mounted composer reports its live draft, including unsaved edits.
    // Unknown/restored drafts are retained until their contents are known.
    setState((current) => closeEmptyDraftTabs(current, activeId, draftEmptiness.current, promotedDraft?.draftId));
  }, [activeId, promotedDraft?.draftId, visible]);
  useEffect(() => {
    if (!visible) return;
    setState((current) => {
      let next = current;
      for (const id of processing.keys()) {
        if (next.closed.includes(id) || next.tabs.some((tab) => tab.id === id)) continue;
        next = openTab(next, lookup.get(id) ?? { id, title: id, project: '', pinned: false });
      }
      return next;
    });
    // The registry, not title updates, determines when a new background run opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processing, visible]);
  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify(state)); } catch { /* optional persistence */ }
  }, [state]);
  const decorate = useCallback((tab: SessionTab): VisibleTab => ({ ...tab, ...lookup.get(tab.id), pinned: tab.pinned, status: getStatus(tab.id) }), [getStatus, lookup]);
  const tabs = useMemo(() => state.tabs.map(decorate), [state.tabs, decorate]);
  const background = useMemo(() => [...processing.keys()].filter((id) => !state.tabs.some((tab) => tab.id === id))
    .map((id) => decorate(lookup.get(id) ?? { id, title: id, project: '', pinned: false })), [processing, state.tabs, decorate, lookup]);
  const select = useCallback((id: string) => {
    setState((current) => openTab(current, lookup.get(id) ?? current.tabs.find((tab) => tab.id === id) ?? { id, title: id, project: '', pinned: false }));
    const draft = state.tabs.find((tab) => tab.id === id && tab.draftProjectId);
    if (draft) {
      const owner = projects.find((item) => item.projectId === draft.draftProjectId) ?? (project?.projectId === draft.draftProjectId ? project : undefined);
      if (owner) openDraft?.(owner, id);
      return;
    }
    navigate(id);
  }, [lookup, navigate, openDraft, project, projects, state.tabs]);
  const rename = useCallback(async (id: string, title: string) => {
    if (!state.tabs.some((tab) => tab.id === id && tab.draftProjectId)) await renameSession(id, title);
    // A restored tab may refer to a session outside the currently loaded
    // project pages; update its fallback label as well as the shared cache.
    setState((current) => renameTab(current, id, title.trim()));
  }, [renameSession, state.tabs]);
  const close = useCallback((ids: string[]) => {
    const remaining = state.tabs.filter((tab) => !ids.includes(tab.id));
    setState((current) => closeTabs(current, ids));
    // The only side effect is changing the viewed route; there is deliberately
    // no stop, archive, delete, queue mutation, or WebSocket command.
    if (activeId && ids.includes(activeId)) {
      const oldIndex = state.tabs.findIndex((tab) => tab.id === activeId);
      const next = remaining[Math.min(Math.max(0, oldIndex), remaining.length - 1)];
      if (next) select(next.id);
      else newSession();
    }
  }, [activeId, newSession, select, state.tabs]);
  const createTab = useCallback(() => {
    if (!project || !openDraft) { newSession(); return; }
    openDraft(project, 'draft-tab:' + randomUUID());
  }, [newSession, openDraft, project]);
  const pin = useCallback((id: string) => setState(current => togglePin(current, id)), []);
  const move = useCallback((from: string, to: string) => setState(current => moveTab(current, from, to)), []);
  const value = useMemo(() => ({ visible, style, activeId, tabs, background, select, close, newSession: createTab, rename, reportDraft, pin, move }),
    [visible, style, activeId, tabs, background, select, close, createTab, rename, reportDraft, pin, move]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
