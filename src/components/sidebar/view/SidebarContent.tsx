import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { Trash2, Zap } from 'lucide-react';

import { isChatProject } from '../../../../shared/conversationMode';
import { useSessionTabs } from '../../main-content/SessionTabsContext';
import { closeTabs } from '../../main-content/sessionTabsModel';
import { updateSessionTabs } from '../../main-content/sessionTabsStore';
import { ScrollArea } from '../../../shared/view/ui';
import { useQuickChatStore } from '../../../stores/useQuickChatStore';
import { api, authenticatedFetch } from '../../../utils/api';
import { showErrorToast } from '../../../stores/useToastStore';
import type { Project } from '../../../types/app';
import { useSidebarFilter } from '../hooks/useSidebarFilter';
import type { ArchivedProjectListItem, ArchivedSessionListItem, SessionWithProvider } from '../types/types';
import { collectWorkRows, countWorkRows } from '../utils/workList';

import SidebarArchiveContent from './SidebarArchiveContent';
import SidebarFilterInput from './SidebarFilterInput';
import SidebarFooter from './SidebarFooter';
import SidebarHeader from './SidebarHeader';
import SidebarNavigationTabs from './SidebarNavigationTabs';
import SidebarProjectList, { type SidebarProjectListProps } from './SidebarProjectList';
import SidebarSection from './SidebarSection';
import SidebarResizableFrame from './SidebarResizableFrame';
import SidebarWorkspacePicker from './SidebarWorkspacePicker';
import SidebarWorkCounts from './SidebarWorkCounts';
import SidebarWorkList from './SidebarWorkList';
import ScheduledTasksControl from './ScheduledTasksControl';

type SidebarContentProps = {
  isPWA: boolean;
  isMobile: boolean;
  isArchiveOpen: boolean;
  archivedProjects: ArchivedProjectListItem[];
  archivedSessions: ArchivedSessionListItem[];
  archivedSessionsCount: number;
  isArchivedSessionsLoading: boolean;
  archiveLoadError: string | null;
  onOpenArchive: () => void;
  onCloseArchive: () => void;
  onRestoreArchivedProject: (projectId: string) => void;
  onArchivedSessionClick: (session: ArchivedSessionListItem) => void;
  onRestoreArchivedSession: (sessionId: string) => void;
  onDeleteArchivedSession: (session: ArchivedSessionListItem) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onSearch: () => void;
  onCreateProject: () => void;
  onCollapseSidebar: () => void;
  onOpenStats?: () => void;
  currentVersion: string;
  onShowSettings: () => void;
  projectListProps: SidebarProjectListProps;
  t: TFunction;
};

export default function SidebarContent({
  isPWA,
  isMobile,
  isArchiveOpen,
  archivedProjects,
  archivedSessions,
  archivedSessionsCount,
  isArchivedSessionsLoading,
  archiveLoadError,
  onOpenArchive,
  onCloseArchive,
  onRestoreArchivedProject,
  onArchivedSessionClick,
  onRestoreArchivedSession,
  onDeleteArchivedSession,
  onRefresh,
  isRefreshing,
  onSearch,
  onCreateProject,
  onCollapseSidebar,
  onOpenStats,
  currentVersion,
  onShowSettings,
  projectListProps,
  t,
}: SidebarContentProps) {
  const [mode, setMode] = useState<'chat' | 'code'>(() => isChatProject(projectListProps.selectedProject) ? 'chat' : 'code');
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [workOpen, setWorkOpen] = useState(true);
  const [sessionsOnly, setSessionsOnly] = useState(() => {
    try { return localStorage.getItem('sidebar-view-mode') === 'sessions'; } catch { return false; }
  });
  const [chooseWorkspace, setChooseWorkspace] = useState(false);
  const [creatingQuickChat, setCreatingQuickChat] = useState(false);
  const quickCreation = useRef(false);
  const conversationRequest = useRef(0);
  const preparedChatProject = useRef<Project | null>(null);
  const selectionRef = useRef('');
  selectionRef.current = JSON.stringify([projectListProps.selectedProject?.projectId, projectListProps.selectedSession?.id]);
  const [editOrigin, setEditOrigin] = useState<'tree' | 'work' | 'sessions'>('tree');
  const changeView = (next: boolean) => {
    listProps.onCancelEditingSession();
    setChooseWorkspace(false);
    setSessionsOnly(next);
    try { localStorage.setItem('sidebar-view-mode', next ? 'sessions' : 'workspaces'); } catch { /* optional persistence */ }
  };
  const selectedProject = projectListProps.selectedProject;
  const lastModeSelection = useRef<Partial<Record<'chat' | 'code', { projectId: string; sessionId: string | null }>>>({});
  useEffect(() => {
    if (!selectedProject) return;
    const selectedMode = isChatProject(selectedProject) ? 'chat' : 'code';
    lastModeSelection.current[selectedMode] = { projectId: selectedProject.projectId, sessionId: projectListProps.selectedSession?.id ?? null };
  }, [selectedProject, projectListProps.selectedSession?.id]);

  const availableProjects = projectListProps.projects.filter(project => isChatProject(project) === (mode === 'chat'));
  const modeProps = { ...projectListProps, projects: availableProjects, filteredProjects: projectListProps.filteredProjects.filter(project => isChatProject(project) === (mode === 'chat')) };
  useEffect(() => {
    if (selectedProject) setMode(isChatProject(selectedProject) ? 'chat' : 'code');
  }, [selectedProject]);
  const selectedProjectIsAvailable = selectedProject !== null
    && availableProjects.some((project) => project.projectId === selectedProject.projectId);
  const canCreateSession = mode === 'chat' || availableProjects.length > 0;
  // Nothing to filter and nothing to report until the first project exists:
  // the empty workspace is one action (add a project) and one line saying so.
  const hasProjects = availableProjects.length > 0 || projectListProps.isLoading;
  const filter = useSidebarFilter(modeProps);
  const listProps = filter.listProps;
  // Counts describe the whole workspace, not the filtered view: the heading is
  // a status line, and hiding a failed run behind a filter would be a lie.
  const hideRunning = useSessionTabs()?.visible === true;
  const workRows = collectWorkRows(modeProps).filter((row) => !hideRunning || row.status !== 'running');
  const workCounts = countWorkRows(workRows);
  // Work is a status area - what runs, waits, failed, or finished unread. It
  // appears when there is something to report and not before; a permanent
  // empty header asking the user to start a conversation was not status.
  const showWork = hasProjects && workRows.length > 0;
  const showsFilterEmptyState = filter.active && filter.matchCount === 0 && !projectListProps.isLoading;
  const setFilterQuery = filter.setQuery;
  const filterInputRef = filter.inputRef;
  const filterQuery = filter.query;
  const noConversationOpen = projectListProps.selectedSession === null;
  const quickChat = useQuickChatStore((state) => state.quickChat);
  // The disposable chat only earns a row once its first turn created a session;
  // before that it is just the new conversation the composer is showing.
  const quickChatTarget = (() => {
    const sessionId = quickChat?.sessionId;
    if (!sessionId) return null;
    for (const project of availableProjects) {
      const session = (project.sessions ?? []).find((entry) => String(entry.id) === sessionId);
      if (session) return { project, session: session as SessionWithProvider };
    }
    return null;
  })();
  // The disposable project is hidden from the workspace tree, so the chip
  // cannot rely on finding its row there after a refresh. Its stored ids are
  // enough to reopen it; the route then restores the project it really owns.
  const quickChatRow = quickChatTarget
    ? { session: quickChatTarget.session, projectId: quickChatTarget.project.projectId }
    : quickChat?.sessionId
      ? {
        session: {
          id: quickChat.sessionId,
          summary: '',
          __provider: 'gjc' as const,
          __projectId: quickChat.sessionProjectId ?? quickChat.projectId,
        },
        projectId: quickChat.sessionProjectId ?? quickChat.projectId,
      }
      : null;

  // With no conversation open there is nowhere else for a keystroke to go, so
  // typing starts a conversation search. It is deliberately only that case: a
  // field keeps its keys, and with a chat open the composer owns them - the
  // old document-wide shortcut stole the text that was meant for the message.
  useEffect(() => {
    if (isArchiveOpen || !noConversationOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.length !== 1 || event.key === ' ') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return;
      event.preventDefault();
      setFilterQuery(filterQuery + event.key);
      filterInputRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [filterInputRef, filterQuery, isArchiveOpen, noConversationOpen, setFilterQuery]);

  // A conversation in Work is also in its workspace's tree. Only the list the
  // user picked it from shows it selected - two highlighted rows read as two
  // selections. Work gives the highlight back once the row leaves it (a
  // finished run becomes idle when opened), and a selection that arrived
  // from elsewhere (the palette, a link) belongs to the tree.
  const [selectionOrigin, setSelectionOrigin] = useState<'tree' | 'work'>('tree');
  const selectedId = listProps.selectedSession?.id;
  const workOwnsSelection = selectionOrigin === 'work' && workRows.some((row) => row.session.id === selectedId);
  const treeProps: SidebarProjectListProps = {
    ...listProps,
    selectionShownInWork: workOwnsSelection,
    editingSession: editOrigin === 'tree' ? listProps.editingSession : null,
    onStartEditingSession: (id, name) => { setEditOrigin('tree'); listProps.onStartEditingSession(id, name); },
    onSessionSelect: (session, projectId) => {
      setSelectionOrigin('tree');
      listProps.onSessionSelect(session, projectId);
    },
  };
  const workProps: SidebarProjectListProps = {
    ...listProps,
    selectedSession: workOwnsSelection ? listProps.selectedSession : null,
    editingSession: editOrigin === 'work' ? listProps.editingSession : null,
    onStartEditingSession: (id, name) => { setEditOrigin('work'); listProps.onStartEditingSession(id, name); },
    onSessionSelect: (session, projectId) => {
      setSelectionOrigin('work');
      listProps.onSessionSelect(session, projectId);
    },
  };

  // The disposable chat is deleted when its conversation is left, and only
  // then: opening the same page in another window and starting a chat there is
  // not a reason to lose it. Its own trash button in the row deletes on demand.
  const discardQuickChat = useCallback((active = useQuickChatStore.getState().quickChat) => {
    useQuickChatStore.getState().clear();
    if (!active?.sessionId) return;
    const sessionId = active.sessionId;
    // The disposable session is deleted on leave; remove only its tab and
    // record the closure so a late running-session update cannot reopen it.
    updateSessionTabs(current => closeTabs(current, [sessionId]));
    // A temporary chat is disposable, and in a repository it usually runs in a
    // managed worktree. Releasing that checkout refuses when it has changes,
    // and the refusal used to be swallowed: the chip vanished while the
    // conversation stayed in the list. Discarding the worktree is what a
    // temporary chat's checkout is for, so the delete goes through.
    void api.deleteSession(active.sessionId, true, { discardWorktree: true })
      .catch(() => undefined)
      .finally(() => onRefresh());
  }, [onRefresh]);

  // A move away from the open quick chat deletes it. Merely restoring it from
  // storage on mount, or staying on it, does nothing.
  const previousSelectedSessionId = useRef<string | null>(projectListProps.selectedSession?.id ?? null);
  useEffect(() => {
    const selected = projectListProps.selectedSession?.id ?? null;
    const previous = previousSelectedSessionId.current;
    previousSelectedSessionId.current = selected;
    const active = useQuickChatStore.getState().quickChat;
    if (!active?.sessionId || active.sessionId !== previous || active.sessionId === selected) return;
    discardQuickChat(active);
  }, [discardQuickChat, projectListProps.selectedSession?.id]);

  const createConversation = async () => {
    const request = ++conversationRequest.current;
    setCreatingConversation(true);
    try {
      let project = projectListProps.projects.find(isChatProject) ?? preparedChatProject.current;
      if (!project) {
        const response = await authenticatedFetch('/api/providers/chat-workspace', { method: 'POST' });
        if (!response.ok) throw new Error('Could not prepare a chat draft.');
        const body = await response.json() as { data?: Project };
        project = body.data ?? null;
        if (!project?.projectId || !isChatProject(project)) throw new Error('Chat workspace was not returned.');
        preparedChatProject.current = project;
      }
      // A late response must never switch the user back from Code.
      if (request !== conversationRequest.current) return;
      discardQuickChat();
      setMode('chat');
      projectListProps.onNewSession(project);
      void onRefresh();
    } catch (error) { if (request === conversationRequest.current) showErrorToast(error instanceof Error ? error.message : 'Could not start chat draft.'); }
    finally { if (request === conversationRequest.current) setCreatingConversation(false); }
  };
  const switchMode = (next: 'chat' | 'code') => {
    if (next === mode) return;
    ++conversationRequest.current;
    setCreatingConversation(false);
    setMode(next);
    setChooseWorkspace(false);
    const candidates = projectListProps.projects.filter(item => isChatProject(item) === (next === 'chat'));
    const previous = lastModeSelection.current[next];
    const project = candidates.find(item => item.projectId === previous?.projectId) ?? candidates[0];
    discardQuickChat();
    if (project) {
      const saved = project.sessions?.find(item => item.id === previous?.sessionId);
      const target = saved ?? project.sessions?.[0];
      if (target) projectListProps.onSessionSelect({ ...target, __provider: target.__provider ?? target.provider ?? 'gjc' }, project.projectId);
      else if (next === 'chat') projectListProps.onNewSession(project);
      else projectListProps.onProjectSelect(project);
    } else if (next === 'chat') void createConversation();
    else projectListProps.onProjectSelect(null);
  };
  const createSession = () => {
    if (mode === 'chat') { if (!creatingConversation) void createConversation(); return; }
    if (sessionsOnly) { setChooseWorkspace((open) => !open); return; }
    const project = selectedProjectIsAvailable ? selectedProject : availableProjects[0];
    if (!project) {
      return;
    }
    // An ordinary conversation ends the temporary one, even when the selection
    // itself does not change (leaving a quick chat with nothing selected used
    // to keep its row alive).
    discardQuickChat();
    projectListProps.onNewSession(project);
  };

  const createQuickChat = async () => {
    if (quickCreation.current) return;
    quickCreation.current = true;
    setCreatingQuickChat(true);
    const selection = selectionRef.current;
    const previous = useQuickChatStore.getState().quickChat;
    try {
      // Allocate the disposable workspace and session BEFORE showing the chat,
      // so the header, shell, tools and first message all use its actual cwd.
      const response = await authenticatedFetch('/api/providers/quick-chat-sessions', {
        method: 'POST', body: JSON.stringify({ provider: 'gjc' }),
      });
      if (!response.ok) throw new Error(`Quick chat failed (${response.status}).`);
      const payload = await response.json() as { data?: { sessionId?: string; project?: Project } };
      const id = payload.data?.sessionId;
      const project = payload.data?.project;
      if (!id || !project?.projectId) throw new Error('No disposable workspace returned.');
      if (selectionRef.current !== selection || useQuickChatStore.getState().quickChat !== previous) {
        await api.deleteSession(id, true, { discardWorktree: true });
        return;
      }
      discardQuickChat(previous);
      const store = useQuickChatStore.getState();
      store.start(project.projectId, projectListProps.selectedSession?.id ?? null);
      store.attachSession(project.projectId, id, project.projectId);
      projectListProps.onProjectSelect(project);
      projectListProps.onSessionSelect({ id, summary: '', __provider: 'gjc', __projectId: project.projectId }, project.projectId);
      void onRefresh();
    } catch (error) {
      showErrorToast(error instanceof Error ? error.message : 'Could not start Quick chat.');
    } finally {
      quickCreation.current = false;
      setCreatingQuickChat(false);
    }
  };

  return (
    <SidebarResizableFrame isMobile={isMobile} t={t}>
      <SidebarHeader
        isPWA={isPWA}
        isMobile={isMobile}
        onSearch={onSearch}
        onCollapseSidebar={onCollapseSidebar}
        onOpenStats={onOpenStats}
        t={t}
      />

      {!isArchiveOpen && (
        <>
          <div className="mx-2 mb-2 grid grid-cols-2 gap-1 rounded-lg bg-muted/50 p-1 text-xs">
            <button type="button" aria-pressed={mode === 'chat'} className={mode === 'chat' ? 'rounded-md bg-background px-2 py-1.5 font-medium shadow-sm' : 'rounded-md px-2 py-1.5 text-muted-foreground'} onClick={() => switchMode('chat')}>Chat</button>
            <button type="button" aria-pressed={mode === 'code'} className={mode === 'code' ? 'rounded-md bg-background px-2 py-1.5 font-medium shadow-sm' : 'rounded-md px-2 py-1.5 text-muted-foreground'} onClick={() => switchMode('code')}>Code</button>
          </div>
          {canCreateSession && (
            <SidebarNavigationTabs
              onCreateSession={createSession}
              mode={mode}
              onCreateQuickChat={mode === 'chat' || creatingQuickChat ? undefined : () => { void createQuickChat(); }}
              t={t}
            />
          )}
          <ScheduledTasksControl />
          {mode === 'code' && hasProjects && (
            <div className="mx-2 mb-2 grid grid-cols-2 gap-1 rounded-lg bg-muted/50 p-1 text-xs">
              <button type="button" aria-label={t('projects.workspaceView', { defaultValue: 'Workspace view' })} aria-pressed={!sessionsOnly} className={`rounded-md px-2 py-1.5 ${!sessionsOnly ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground'}`} onClick={() => changeView(false)}>{t('projects.title')}</button>
              <button type="button" aria-label={t('sessions.flatView', { defaultValue: 'Sessions' })} aria-pressed={sessionsOnly} className={`rounded-md px-2 py-1.5 ${sessionsOnly ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground'}`} onClick={() => changeView(true)}>{t('sessions.flatView', { defaultValue: 'Sessions' })}</button>
            </div>
          )}
          {mode === 'code' && sessionsOnly && chooseWorkspace && (
            <SidebarWorkspacePicker
              projects={availableProjects}
              isMobile={isMobile}
              t={t}
              onClose={() => setChooseWorkspace(false)}
              onSelect={(project) => {
                setChooseWorkspace(false);
                discardQuickChat();
                projectListProps.onNewSession(project);
              }}
              onCreateProject={() => { setChooseWorkspace(false); onCreateProject(); }}
            />
          )}
          {mode === 'code' && quickChatRow ? (
            <div className="mx-2 mb-2 flex items-center gap-1 rounded-lg border border-border bg-card/60 pl-2.5">
              <Zap className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <button
                type="button"
                onClick={() => listProps.onSessionSelect(quickChatRow.session, quickChatRow.projectId)}
                className="min-w-0 flex-1 truncate py-1.5 text-left text-xs font-medium text-foreground"
                title="Quick chat — deleted when you leave this chat"
              >
                Quick chat
              </button>
              <button
                type="button"
                onClick={() => discardQuickChat()}
                aria-label="Delete quick chat"
                title="Delete quick chat"
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </div>
          ) : null}
          {hasProjects && (
            <SidebarFilterInput
              value={filterQuery}
              onChange={setFilterQuery}
              inputRef={filterInputRef}
              onCreateProject={sessionsOnly ? undefined : onCreateProject}
              t={t}
            />
          )}
        </>
      )}

      <ScrollArea className="flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2">
        {isArchiveOpen ? (
          <SidebarArchiveContent
            archivedProjects={archivedProjects}
            archivedSessions={archivedSessions}
            archivedSessionsCount={archivedSessionsCount}
            isArchivedSessionsLoading={isArchivedSessionsLoading}
            archiveLoadError={archiveLoadError}
            onRetry={onOpenArchive}
            onCloseArchive={onCloseArchive}
            onRestoreArchivedProject={onRestoreArchivedProject}
            onArchivedSessionClick={onArchivedSessionClick}
            onRestoreArchivedSession={onRestoreArchivedSession}
            onDeleteArchivedSession={onDeleteArchivedSession}
            t={t}
          />
        ) : (
          <div className="space-y-2">
            {showsFilterEmptyState && (
              <p className="px-3 py-2 text-sm text-muted-foreground" role="status" data-testid="sidebar-filter-empty">
                {t('filter.noMatches', { query: filter.query.trim() })}
              </p>
            )}
            {/* Active conversations lead: they are the rows that want an
                answer, and they used to sit under every project. */}
            {mode === 'chat' || sessionsOnly ? (
              <SidebarWorkList allSessions projectListProps={{ ...listProps, editingSession: editOrigin === 'sessions' ? listProps.editingSession : null, onStartEditingSession: (id, name) => { setEditOrigin('sessions'); listProps.onStartEditingSession(id, name); } }} />
            ) : <>
            {showWork && (
              <SidebarSection
                id="sidebar-work"
                title={t('sessions.work')}
                open={workOpen}
                onOpenChange={setWorkOpen}
                trailing={<SidebarWorkCounts counts={workCounts} t={t} />}
              >
                <SidebarWorkList projectListProps={workProps} hideRunning={hideRunning} />
              </SidebarSection>
            )}
            <section id="sidebar-projects-content" aria-label={t('projects.title')}>
              <SidebarProjectList {...treeProps} onCreateProject={onCreateProject} showSessions />
            </section>
            </>}
          </div>
        )}
      </ScrollArea>

      <SidebarFooter
        currentVersion={currentVersion}
        onOpenArchive={onOpenArchive}
        onRefresh={onRefresh}
        isRefreshing={isRefreshing}
        onShowSettings={onShowSettings}
        t={t}
      />
    </SidebarResizableFrame>
  );
}
