import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { SessionTabsProvider } from '../main-content/SessionTabsContext';
import { useSessionTabsSync } from '../main-content/sessionTabsSync';
import { useSessionDraftSync } from '../chat/hooks/sessionDraftSync';
import { useUiPreferencesSync } from '../../hooks/useUiPreferencesSync';
import Sidebar from '../sidebar/view/Sidebar';
import { MobileDrawer } from '../../shared/view/ui';
import MainContent from '../main-content/view/MainContent';
import type { MainContentProps } from '../main-content/types/types';
import CommandPalette from '../command-palette/CommandPalette';
import StatsPage from '../stats/view/StatsPage';
import { useWebSocket } from '../../contexts/WebSocketContext';
import { usePaletteOpsRegister } from '../../stores/usePaletteOpsStore';
import { useDeviceSettings } from '../../hooks/useDeviceSettings';
import { useSessionProtection } from '../../hooks/useSessionProtection';
import { useProjectsState } from '../../hooks/useProjectsState';
import { useQueuedMessageAutoSend } from '../../hooks/useQueuedMessageAutoSend';
import { useSessionAttentionSync } from '../../hooks/useSessionAttentionSync';

import AcpPage from './AcpPage';
import { hiddenKeyboardHeight } from './appContentUtils';
import { useRunningSessionsSync } from './useRunningSessionsSync';
import { useAppMessageSender } from './useAppMessageSender';

type SidebarLayerProps = {
  isMobile: boolean;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  closeLabel: string;
  sidebarProps: Parameters<typeof Sidebar>[0];
};

function SidebarLayer({ isMobile, isOpen, onOpenChange, closeLabel, sidebarProps }: SidebarLayerProps) {
  if (!isMobile) {
    return (
      <div className="h-full shrink-0 border-r border-border/50">
        <Sidebar {...sidebarProps} />
      </div>
    );
  }

  return (
    <MobileDrawer
      side="left"
      open={isOpen}
      onOpenChange={onOpenChange}
      closeLabel={closeLabel}
      keepMounted
      className="z-50"
      panelClassName="w-[85vw] max-w-sm border-r border-border/40 bg-card sm:w-80"
    >
      <Sidebar {...sidebarProps} />
    </MobileDrawer>
  );
}

export default function AppContent() {
  const navigate = useNavigate();
  // The usage dashboard is a route of the same shell, so the sidebar and the
  // socket survive the visit instead of the page reloading around it.
  const pathname = useLocation().pathname.replace(/\/+$/, '');
  const showingStats = pathname === '/stats';
  const showingAcp = pathname === '/acp';
  const { sessionId } = useParams<{ sessionId?: string }>();
  const { t } = useTranslation('common');
  const { isMobile } = useDeviceSettings({ trackPWA: false });
  const { ws, sendMessage: sendToServer, subscribe } = useWebSocket();
  useSessionTabsSync(subscribe);
  useSessionDraftSync(subscribe);
  useUiPreferencesSync(subscribe);
  // Answering an approval and starting a run are facts the sidebar's status
  // model needs, and they only ever appear on the outgoing side of the socket.
  const sendMessage = useAppMessageSender(sendToServer);
  const {
    processingSessions,
    markSessionProcessing: markProcessing,
    markSessionIdle: markIdle,
    syncProcessingSessions,
  } = useSessionProtection();

  const {
    projects,
    selectedProject,
    selectedSession,
    sidebarOpen,
    isLoadingProjects,
    newSessionTrigger,
    draftTabId,
    setDraftTabId,
    setSidebarOpen,
    setIsInputFocused,
    openSettings,
    refreshProjectsSilently,
    registerOptimisticSession,
    sidebarSharedProps,
    handleNewSession,
  } = useProjectsState({
    sessionId,
    navigate,
    subscribe,
    isMobile,
    activeSessions: processingSessions,
  });

  const activeSessionId = draftTabId ? null : selectedSession ? selectedSession.id : (sessionId ?? null);
  const [promotedDraft, setPromotedDraft] = useState<{ draftId: string; sessionId: string } | null>(null);
  useQueuedMessageAutoSend({
    processingSessions,
    activeSessionId,
    ws,
    sendMessage,
    markSessionProcessing: markProcessing,
  });

  useRunningSessionsSync(syncProcessingSessions);
  useSessionAttentionSync({ subscribe, viewedSessionId: activeSessionId, processingSessions });

  const showSidebar = useCallback(() => setSidebarOpen(true), [setSidebarOpen]);
  const startNewChat = useCallback(
    () => selectedProject && handleNewSession(selectedProject),
    [handleNewSession, selectedProject],
  );
  const newSessionFromTabs = useCallback((target = selectedProject) => {
    if (target) handleNewSession(target, null);
    else sidebarSharedProps.onProjectSelect(null);
  }, [handleNewSession, selectedProject, sidebarSharedProps]);
  const navigateToSession = useCallback(
    (targetSessionId: string, options?: { replace?: boolean }) => {
      setDraftTabId(null);
      const existing = projects.flatMap(project => project.sessions ?? []).find(session => session.id === targetSessionId);
      if (existing && !options?.replace) sidebarSharedProps.onSessionSelect(existing);
      else navigate(`/session/${targetSessionId}`, { replace: options?.replace === true });
    },
    [navigate, projects, setDraftTabId, sidebarSharedProps],
  );
  const establishSession = useCallback<MainContentProps['onSessionEstablished']>(
    (targetSessionId, context) => {
      if (draftTabId) setPromotedDraft({ draftId: draftTabId, sessionId: targetSessionId });
      registerOptimisticSession({ ...context, sessionId: targetSessionId });
    },
    [draftTabId, registerOptimisticSession],
  );

  usePaletteOpsRegister({
    openSettings,
    refreshProjects: refreshProjectsSilently,
    startNewChat,
  });

  useEffect(() => {
    const viewport = window.visualViewport;
    if (viewport === null) return;

    const writeInset = () => {
      const root = document.documentElement;
      root.style.setProperty('--keyboard-height', `${hiddenKeyboardHeight(root.clientHeight, viewport.height)}px`);
    };
    writeInset();
    viewport.addEventListener('resize', writeInset);
    return () => viewport.removeEventListener('resize', writeInset);
  }, []);

  return (
    <SessionTabsProvider projects={projects} project={selectedProject} session={selectedSession}
      activeId={draftTabId ?? activeSessionId} draftId={draftTabId} promotedDraft={promotedDraft} openDraft={handleNewSession} processing={processingSessions} available={!showingStats && !showingAcp && !isLoadingProjects}
      navigate={navigateToSession} newSession={newSessionFromTabs}>
    {/* Sideways drags belong to the drawers. Without this the browser treats them as a
        scroll and throttles the touch events. Sideways scrollers inside still scroll. */}
    <div className="fixed inset-0 flex bg-background" style={isMobile ? { touchAction: 'pan-y' } : undefined}>
      <SidebarLayer
        isMobile={isMobile}
        isOpen={sidebarOpen}
        onOpenChange={setSidebarOpen}
        closeLabel={t('versionUpdate.ariaLabels.closeSidebar')}
        sidebarProps={{
          ...sidebarSharedProps,
          onOpenStats: () => {
            // On a phone the sidebar is a drawer: opening the dashboard has to
            // put it away, or the page appears behind an open curtain.
            if (isMobile) setSidebarOpen(false);
            navigate('/stats');
          },
        }}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {showingAcp ? <AcpPage workspace={selectedProject?.fullPath} onMenuClick={showSidebar} onSettings={() => openSettings('acp')} /> : showingStats ? <StatsPage /> : <MainContent
          selectedProject={selectedProject}
          selectedSession={selectedSession}
          ws={ws}
          sendMessage={sendMessage}
          isMobile={isMobile}
          onMenuClick={showSidebar}
          isLoading={isLoadingProjects}
          onInputFocusChange={setIsInputFocused}
          onSessionProcessing={markProcessing}
          onSessionIdle={markIdle}
          processingSessions={processingSessions}
          onNavigateToSession={navigateToSession}
          onNewSession={handleNewSession}
          onSessionEstablished={establishSession}
          onShowSettings={openSettings}
          newSessionTrigger={newSessionTrigger}
          draftTabId={draftTabId}
        />}
      </div>

      <CommandPalette
        selectedProject={selectedProject}
        currentSessionId={sessionId}
        onStartNewChat={handleNewSession}
        onOpenSettings={() => openSettings()}
      />
    </div>
    </SessionTabsProvider>
  );
}
