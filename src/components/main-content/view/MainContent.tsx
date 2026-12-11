import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isChatProject } from '../../../../shared/conversationMode';
import type { MainContentProps } from '../types/types';
import { usePaletteOpsRegister } from '../../../stores/usePaletteOpsStore';
import { SessionStatusProvider } from '../../../contexts/SessionStatusContext';
import { useUiPreferences } from '../../../hooks/useUiPreferences';
import { useFileOpenResolver } from '../../../hooks/useFileOpenResolver';
import { useSessionStore } from '../../../stores/useSessionStore';
import { useAgentSidebar } from '../../agent-sidebar/hooks/useAgentSidebar';
import { MIN_AGENT_SIDEBAR_CHAT_WIDTH } from '../../agent-sidebar/agentSidebarState';
import { api } from '../../../utils/api';
import { openBrowserUrl } from '../../../utils/externalLink';
import { hasBuiltinBrowserBridge, builtinBrowserFailure, builtinBrowserOwnerId, openBuiltinBrowser as requestBuiltinBrowser, type BuiltinBrowserFailure } from '../../../utils/builtinBrowser';
import { useGoalControls } from '../../chat/hooks/useGoalControls';
import { parseGoalSlashArgs } from '../../chat/utils/goalSlashCommand';
import { GJC_GOAL_MAX_OBJECTIVE } from '../../../../shared/gjc-goal';
import { showErrorToast } from '../../../stores/useToastStore';
import GoalSlashDialog from '../../chat/view/GoalSlashDialog';
import { useSessionLocation } from '../../chat/hooks/useSessionLocation';

import MainContentHeader from './MainContentHeader';
import BrowserPanel from './BrowserPanel';
import MainContentStateView from './MainContentStateView';
import ErrorBoundary from './ErrorBoundary';

const AcpConversation = lazy(() => import('../../acp/AcpConversation'));
const ChatInterface = lazy(() => import('../../chat/view/ChatInterface'));
const AgentSidebar = lazy(() => import('../../agent-sidebar/view/AgentSidebar'));

function MainContent({
  selectedProject,
  selectedSession,
  ws,
  sendMessage,
  isMobile,
  onMenuClick,
  isLoading,
  onInputFocusChange,
  onSessionProcessing,
  onSessionIdle,
  processingSessions,
  onNavigateToSession,
  onNewSession,
  onSessionEstablished,
  onShowSettings,
  newSessionTrigger,
  draftTabId,
}: MainContentProps) {
  const { t } = useTranslation(['common', 'settings']);
  const { showImagePreviews, toolOutputDensity, sendByCtrlEnter } = useUiPreferences().preferences;
  const sessionStore = useSessionStore();
  // The agent sidebar is the one right-hand surface; its hook owns the only
  // right-rail state left, a persisted open/closed record.
  const agentSidebar = useAgentSidebar();
  usePaletteOpsRegister({ toggleAgentPanel: agentSidebar.toggle });
  const sessionLocation = useSessionLocation(selectedSession?.id);
  // Where the selected session runs (its worktree, once known) or, with no
  // session, the project itself. The sidebar's Environment block reads git
  // from here.
  const chatMode = isChatProject(selectedProject);
  const sourceProvider = selectedSession?.id.startsWith('acp:') ? 'acp' : selectedSession?.provider ?? selectedSession?.__provider;
  const goalControls = useGoalControls(chatMode || (sourceProvider && sourceProvider !== 'gjc') ? null : selectedSession?.id ?? null, selectedProject?.projectId ?? null);
  const openGoalSidebar = agentSidebar.open;
  const [goalDialog, setGoalDialog] = useState<{ sessionId: string | null; initialObjective: string; confirmDrop: boolean } | null>(null);
  const goalSessionRef = useRef(selectedSession?.id ?? null);
  goalSessionRef.current = selectedSession?.id ?? null;
  const handleGoalCommand = useCallback((args: string) => {
    if (chatMode || sourceProvider === 'acp' || (sourceProvider && sourceProvider !== 'gjc')) {
      showErrorToast('Goal mode is available in GJC Code sessions only.');
      return;
    }
    const sessionId = selectedSession?.id ?? null;
    const command = parseGoalSlashArgs(args);
    const openDialog = (initialObjective = '', confirmDrop = false) => {
      setGoalDialog({ sessionId, initialObjective, confirmDrop });
    };
    if (command.kind === 'open' || command.kind === 'show') { openDialog(); return; }
    if (command.kind === 'control' && command.operation === 'drop') { openDialog('', true); return; }
    if (!sessionId) { openDialog(command.kind === 'create' ? command.objective : ''); return; }
    if (command.kind === 'create' && command.objective.length > GJC_GOAL_MAX_OBJECTIVE) {
      showErrorToast(`Goal objective must be at most ${GJC_GOAL_MAX_OBJECTIVE.toLocaleString()} characters.`);
      openDialog(command.objective);
      return;
    }
    void (async () => {
      // The active-session query can still be loading when a slash command is
      // sent. Refresh first, then mutate the authenticated, goal-ID-bound view.
      const fresh = await goalControls.refresh();
      if (fresh.error) throw fresh.error;
      if (!fresh.data?.canControl) throw new Error('Goal controls are unavailable for this session or owner.');
      if (command.kind === 'create') {
        if (fresh.data.goal && fresh.data.goal.status !== 'complete') {
          throw new Error('A goal already exists. Pause, resume, or drop it before starting another.');
        }
        await goalControls.control({ operation: 'create', objective: command.objective });
      } else if (command.kind === 'control') {
        if (!fresh.data.goal) throw new Error('No goal exists in this session. Use /goal to create one.');
        await goalControls.control({ operation: command.operation });
      }
      if (goalSessionRef.current === sessionId) openGoalSidebar();
    })().catch((error: unknown) => {
      if (goalSessionRef.current !== sessionId) return;
      showErrorToast(error instanceof Error ? error.message : 'Goal command failed.');
      // A rejected inline objective is still the user's unsent work. The
      // composer has consumed the slash command, so retain the objective in
      // the goal editor where the user can review or retry it.
      if (command.kind === 'create') openDialog(command.objective);
    });
  }, [chatMode, goalControls, openGoalSidebar, selectedSession?.id, sourceProvider]);
  useEffect(() => {
    if (goalDialog && goalDialog.sessionId !== (selectedSession?.id ?? null)) setGoalDialog(null);
  }, [goalDialog, selectedSession?.id]);
  const shownGoals = useRef(new Set<string>());
  const goal = goalControls.snapshot?.goal;
  useEffect(() => {
    if (chatMode || !goal) return;
    const identity = JSON.stringify([selectedSession?.id, goal.id, goal.status, goalControls.snapshot?.resumeRequired]);
    if (shownGoals.current.has(identity)) return;
    shownGoals.current.add(identity);
    openGoalSidebar();
  }, [chatMode, goal, goalControls.snapshot?.resumeRequired, openGoalSidebar, selectedSession?.id]);

  const executionPath = selectedSession ? sessionLocation.data?.cwd ?? undefined : selectedProject?.fullPath;
  const automationSessionId = builtinBrowserOwnerId(selectedProject?.projectId, selectedSession?.id);
  const automationSessionIdRef = useRef(automationSessionId);
  automationSessionIdRef.current = automationSessionId;
  const [browserView, setBrowserView] = useState<{ id: string; url?: string } | null>(null);
  const [browserFailure, setBrowserFailure] = useState<{ kind: BuiltinBrowserFailure; sessionId: string } | null>(null);

  const revealFile = useCallback((path: string) => {
    void api.system.openFile(path).catch((error) => {
      console.error('Failed to open file in the system editor:', error);
    });
  }, []);

  const resolveFile = useFileOpenResolver(selectedProject, revealFile, selectedSession?.id, sessionLocation.data?.cwd);

  usePaletteOpsRegister({
    openFile: revealFile,
    openFileInEditor: resolveFile,
    openBuiltinBrowser: (address: string) => {
      if (!automationSessionId) {
        return;
      }
      const requestSessionId = automationSessionId;
      setBrowserFailure(null);
      if (!hasBuiltinBrowserBridge()) { setBrowserView({ id: requestSessionId, url: address }); return; }
      void requestBuiltinBrowser(requestSessionId, address).catch((error) => {
        console.error('Failed to open the built-in browser:', error);
        if (automationSessionIdRef.current === requestSessionId) {
          setBrowserFailure({ kind: builtinBrowserFailure(error), sessionId: requestSessionId });
        }
      });
    },
    openExternalUrl: (address: string) => {
      void openBrowserUrl(address);
    },
  });

  const visibleBrowserFailure = browserFailure?.sessionId === automationSessionId ? browserFailure : null;
  const browserFailureNotice = visibleBrowserFailure ? (
    <p className="mx-3 mt-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
      {t(`automation.builtinBrowser.errors.${visibleBrowserFailure.kind}`, { ns: 'settings' })}
    </p>
  ) : null;

  if (isLoading) {
    return (
      <>
        {browserFailureNotice}
        <MainContentStateView
          mode="loading"
          isMobile={isMobile}
          onMenuClick={onMenuClick}
          onNewSession={onNewSession}
        />
      </>
    );
  }

  if (!selectedProject) {
    return (
      <MainContentStateView
        mode="empty"
        isMobile={isMobile}
        onMenuClick={onMenuClick}
        onNewSession={onNewSession}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <MainContentHeader
        selectedProject={selectedProject}
        selectedSession={selectedSession}
        isMobile={isMobile}
        onMenuClick={onMenuClick}
        sidebarOpen={!chatMode && sourceProvider !== 'acp' && agentSidebar.isOpen}
        chatMode={chatMode || sourceProvider === 'acp'}
        onToggleSidebar={agentSidebar.toggle}
        browserOpen={browserView?.id === automationSessionId}
        onOpenBrowser={sourceProvider !== 'acp' && !hasBuiltinBrowserBridge() && selectedSession?.id ? () => setBrowserView(current => current?.id === selectedSession.id ? null : { id: selectedSession.id }) : undefined}
      />
      {browserFailureNotice}

      <SessionStatusProvider>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/*
          `md:pl-2` is the mirror of the agent lane's own `pl-2`: on desktop the
          conversation sits between the sidebar's border and that lane, and
          without this inset its 16px gutter put the transcript and composer
          hard against the rail while the right-hand side kept a visible gap.
          Below `md` the rail is a drawer and there is no border to clear.
        */}
        <div style={{ minWidth: MIN_AGENT_SIDEBAR_CHAT_WIDTH }} className="flex min-h-0 flex-1 flex-col overflow-hidden md:pl-2">
          <div className="h-full">
            <ErrorBoundary showDetails>
              <Suspense fallback={null}>
                {sourceProvider === 'acp' && selectedSession ? <AcpConversation key={selectedSession.id} session={selectedSession} project={selectedProject} density={toolOutputDensity} /> : <ChatInterface
                  sessionStore={sessionStore}
                  selectedProject={selectedProject}
                  selectedSession={selectedSession}
                  ws={ws}
                  sendMessage={sendMessage}
                  onFileOpen={resolveFile}
                  onInputFocusChange={onInputFocusChange}
                  onSessionProcessing={onSessionProcessing}
                  onSessionIdle={onSessionIdle}
                  processingSessions={processingSessions}
                  onNavigateToSession={onNavigateToSession}
                  onSessionEstablished={onSessionEstablished}
                  onShowSettings={onShowSettings}
                  onGoalCommand={handleGoalCommand}
                  toolOutputDensity={toolOutputDensity}
                  showImagePreviews={showImagePreviews}
                  sendByCtrlEnter={sendByCtrlEnter}
                  newSessionTrigger={newSessionTrigger}
                  draftTabId={draftTabId}
                />}
              </Suspense>
            </ErrorBoundary>
          </div>
        </div>

        {browserView && browserView.id === automationSessionId && <BrowserPanel key={browserView.id + (browserView.url ?? '')} isMobile={isMobile} sessionId={browserView.id} initialUrl={browserView.url} onClose={() => setBrowserView(null)} />}
        {!chatMode && sourceProvider !== 'acp' && agentSidebar.isOpen && (
          <Suspense fallback={null}>
            <AgentSidebar
              isMobile={isMobile}
              projectId={selectedProject.projectId}
              projectPath={executionPath}
              sessionId={selectedSession?.id}
              sessionStore={sessionStore}
              goalControls={goalControls}
              cliResumeCommand={sessionLocation.data?.cliResumeCommand}
              blocks={agentSidebar.blocks}
              onToggleBlock={agentSidebar.toggleBlock}
              onMoveBlock={agentSidebar.moveBlock}
              onClose={agentSidebar.close}
            />
          </Suspense>
        )}
      </div>
      </SessionStatusProvider>
      <GoalSlashDialog
        open={Boolean(goalDialog && goalDialog.sessionId === (selectedSession?.id ?? null))}
        initialObjective={goalDialog?.initialObjective}
        confirmDrop={goalDialog?.confirmDrop}
        sessionAvailable={Boolean(selectedSession?.id && !chatMode && (!sourceProvider || sourceProvider === 'gjc'))}
        {...goalControls}
        onClose={() => setGoalDialog(null)}
      />
    </div>
  );
}

export default MainContent;
