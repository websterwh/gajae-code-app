import { type SyntheticEvent, useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';

import { SessionTabsProvider } from '../main-content/SessionTabsContext';
import Sidebar from '../sidebar/view/Sidebar';
import MainContent from '../main-content/view/MainContent';
import type { MainContentProps } from '../main-content/types/types';
import CommandPalette from '../command-palette/CommandPalette';
import UpdatesPopup from '../updates/UpdatesPopup';
import StatsPage from '../stats/view/StatsPage';
import { useWebSocket } from '../../contexts/WebSocketContext';
import { usePaletteOpsRegister } from '../../stores/usePaletteOpsStore';
import { useDeviceSettings } from '../../hooks/useDeviceSettings';
import { useSessionProtection } from '../../hooks/useSessionProtection';
import { useProjectsState } from '../../hooks/useProjectsState';
import { useQueuedMessageAutoSend } from '../../hooks/useQueuedMessageAutoSend';
import { useSessionAttentionSync } from '../../hooks/useSessionAttentionSync';
import { authenticatedFetch } from '../../utils/api';

import AcpPage from './AcpPage';
import { hiddenKeyboardHeight } from './appContentUtils';
import { useRunningSessionsSync } from './useRunningSessionsSync';
import { useAppMessageSender } from './useAppMessageSender';

type SidebarLayerProps = {
  isMobile: boolean;
  isOpen: boolean;
  onClose: () => void;
  closeLabel: string;
  sidebarProps: Parameters<typeof Sidebar>[0];
};

function SidebarLayer({ isMobile, isOpen, onClose, closeLabel, sidebarProps }: SidebarLayerProps) {
  if (!isMobile) {
    return (
      <div className="h-full shrink-0 border-r border-border/50">
        <Sidebar {...sidebarProps} />
      </div>
    );
  }

  const overlayClass = `fixed inset-0 z-50 flex transition-all duration-150 ease-out ${isOpen ? 'visible opacity-100' : 'invisible opacity-0'}`;
  const panelClass = `relative h-full w-[85vw] max-w-sm transform border-r border-border/40 bg-card transition-transform duration-150 ease-out sm:w-80 ${isOpen ? 'translate-x-0' : '-translate-x-full'}`;
  const stopBubble = (event: SyntheticEvent) => event.stopPropagation();
  const closeFromClick = (event: SyntheticEvent) => {
    event.stopPropagation();
    onClose();
  };
  const closeFromTouch = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  return (
    <div className={overlayClass}>
      <button
        className="fixed inset-0 bg-background/60 backdrop-blur-xs transition-opacity duration-150 ease-out"
        onClick={closeFromClick}
        onTouchStart={closeFromTouch}
        aria-label={closeLabel}
      />
      <div
        className={panelClass}
        onClick={stopBubble}
        onTouchStart={stopBubble}
      >
        <Sidebar {...sidebarProps} />
      </div>
    </div>
  );
}

export default function AppContent() {
  const navigate = useNavigate();
  const acpEnabled = useQuery({
    queryKey: ['acp-agents-available'],
    queryFn: async () => {
      const response = await authenticatedFetch('/api/acp/agents');
      if (!response.ok) return false;
      const data = await response.json();
      return data.registryEnabled === true || (Array.isArray(data.agents) && data.agents.length > 0);
    },
    staleTime: 60_000,
    retry: false,
  }).data === true;
  // The usage dashboard is a route of the same shell, so the sidebar and the
  // socket survive the visit instead of the page reloading around it.
  const pathname = useLocation().pathname.replace(/\/+$/, '');
  const showingStats = pathname === '/stats';
  const showingAcp = pathname === '/acp';
  const { sessionId } = useParams<{ sessionId?: string }>();
  const { t } = useTranslation('common');
  const { isMobile } = useDeviceSettings({ trackPWA: false });
  const { ws, sendMessage: sendToServer, subscribe } = useWebSocket();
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
  const hideSidebar = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  const startNewChat = useCallback(
    () => selectedProject && handleNewSession(selectedProject),
    [handleNewSession, selectedProject],
  );
  const newSessionFromTabs = useCallback(() => {
    if (selectedProject) handleNewSession(selectedProject, null);
  }, [handleNewSession, selectedProject]);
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
    <div className="fixed inset-0 flex bg-background">
      <SidebarLayer
        isMobile={isMobile}
        isOpen={sidebarOpen}
        onClose={hideSidebar}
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
        {acpEnabled && !showingAcp && <Link to="/acp" className="self-end px-3 py-1 text-xs underline">ACP agents (experimental)</Link>}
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

      {/* Updates live in the shell, not in a page: a check that finds a
          package or CLI release is a notice on the side of any view. */}
      <UpdatesPopup />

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
