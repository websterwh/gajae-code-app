import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { ArrowDownIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { beginComposerOperation } from '../../../shared/composerFreeze';
import { useMobileSocketWork } from '../../../hooks/useMobileSocketSleep';
import { PROJECTS_QUERY_KEY, useProjectsQuery } from '../../../hooks/useProjectsQuery';
import { acpRequest, type Agent, type Session as AcpSession } from '../../acp/acpClient';
import { isChatProject } from '../../../../shared/conversationMode';
import PermissionContext from '../../../contexts/PermissionContext';
import { showErrorToast } from '../../../stores/useToastStore';
import { flashTreeMessageBubble, revealMessageAnchor } from '../utils/revealMessageAnchor';
import { usePaletteOps } from '../../../stores/usePaletteOpsStore';
import { draftInputKey, pendingSteerRequest } from '../utils/chatStorage';
import { authenticatedFetch } from '../../../utils/api';
import type { NormalizedMessage } from '../../../stores/useSessionStore';
import { normalizedToChatMessages } from '../hooks/useChatMessages';
import { displayModelId, readSessionFacts, readTokenTotals, type SessionStatusSnapshot } from '../../../contexts/sessionStatusSnapshot';
import { usePublishSessionStatus } from '../../../contexts/SessionStatusContext';
import { useWebSocket } from '../../../contexts/WebSocketContext';
import { useProjectPermissions } from '../../../hooks/useProjectPermissions';
import { useUiPreferences } from '../../../hooks/useUiPreferences';
import type { ProjectSession } from '../../../types/app';
import { useChatComposerState } from '../hooks/useChatComposerState';
import { useSessionLocation } from '../hooks/useSessionLocation';
import { useProjectGitSummary } from '../../workspace/hooks/useProjectGitSummary';
import { useChatProviderState } from '../hooks/useChatProviderState';
import { useChatRealtimeHandlers } from '../hooks/useChatRealtimeHandlers';
import { useChatSessionState } from '../hooks/useChatSessionState';
import { useSessionContextPreview } from '../hooks/useSessionContextPreview';
import { projectSessionContext } from '../utils/projectSessionContext';
import { useEscapeToAbort } from '../hooks/useEscapeToAbort';
import { useOAuthLogin } from '../hooks/useOAuthLogin';
import type { ChatInterfaceProps, ChatMessage } from '../types/types';
import { hasOpenDialog, shouldFocusComposer } from '../utils/composerAutoFocus';
import { deriveLiveActivity } from '../utils/toolActivity';
import { getIntrinsicMessageKey } from '../utils/messageKeys';
import { notifyServerQueueChanged } from '../utils/queuedMessageSync';
import OAuthLoginDialog from '../OAuthLoginDialog';

import SessionWorktreePicker from './SessionWorktreePicker';
import ChatComposer from './ChatComposer';
import ChatMessagesPane from './ChatMessagesPane';
import CommandResultModal from './CommandResultModal';
import BtwPanel, { type BtwExchange } from './BtwPanel';
import SessionTreeDialog, { sessionTreePrompts, type SessionTreePrompt } from './SessionTreeDialog';
import { isReasoningEffort, readReasoningEffort, rememberReasoningEffort, type ReasoningEffort } from './reasoningEffort';

/** How long a refused retry waits for the reconnect before saying so. */
const RETRY_CONNECT_WAIT_MS = 15_000;
const RETRY_POLL_MS = 1_000;

function ComposerSurface(props: ComponentProps<typeof ChatComposer>) {
  return <ChatComposer {...props} />;
}

/** The failure rows that end the transcript, newest first. */
function isFailureMessage(message: ChatMessage | undefined): boolean {
  return Boolean(message && (message.type === 'error' || (message.isSystemNotice === true && message.noticeLevel === 'error')));
}

function trailingFailureIds(messages: readonly ChatMessage[]): string[] {
  const ids: string[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.isSystemNotice && message.noticeLevel !== 'error') continue;
    if (!isFailureMessage(message) || typeof message.id !== 'string') break;
    ids.push(message.id);
  }
  return ids;
}

function ProjectSelectionNotice({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="text-center text-muted-foreground">
        <p className="text-sm">{text}</p>
      </div>
    </div>
  );
}

export function isHistoricalNonGjcReadOnlySession(selectedSession: ProjectSession | null): boolean {
  const sourceProvider = selectedSession?.provider ?? selectedSession?.__provider;
  return Boolean(sourceProvider && sourceProvider !== 'gjc');
}

function ChatInterface({
  selectedProject, selectedSession, ws, sendMessage, onFileOpen, onInputFocusChange,
  onSessionProcessing, onSessionIdle, processingSessions, onNavigateToSession,
  onSessionEstablished, onShowSettings, onGoalCommand, toolOutputDensity,
  showImagePreviews, sendByCtrlEnter, newSessionTrigger, draftTabId, sessionStore,
}: ChatInterfaceProps) {
  const { subscribe } = useWebSocket();
  // Another device changed the queue, or this one was offline: re-read it now.
  useEffect(() => subscribe((event) => {
    if (event.kind === 'chat_schedules_changed' || event.kind === 'websocket_reconnected') notifyServerQueueChanged();
  }), [subscribe]);
  const queryClient = useQueryClient();
  const { data: projects } = useProjectsQuery();
  const acpAgents = useQuery({ queryKey: ['acp-agents-available'], queryFn: async () => { try { return (await acpRequest<{ agents: Agent[] }>('/agents')).agents ?? []; } catch { return []; } }, staleTime: 60_000 }).data ?? [];
  const { t } = useTranslation('chat');
  const streamTimerRef = useRef<number | null>(null);
  const accumulatedStreamRef = useRef('');
  const statusCheckSentAtRef = useRef(new Map<string, number>());

  const clearStreaming = useCallback(() => {
    const timer = streamTimerRef.current;
    if (timer) cancelAnimationFrame(timer);
    streamTimerRef.current = null;
    accumulatedStreamRef.current = '';
  }, []);

  const {
    gjcModel, sessionPinnedModel, pendingPermissionRequests, setPendingPermissionRequests,
    providerModelCatalog, providerModelCacheCatalog, providerModelsRefreshing,
    providerModelsLoading, hardRefreshProviderModels, selectProviderModel,
  } = useChatProviderState({ selectedSession, selectedProject });
  const oauthLogin = useOAuthLogin();
  const projectPermissions = useProjectPermissions(selectedProject?.projectId);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(readReasoningEffort);
  const reasoningSessionRef = useRef<string | null>(selectedSession?.id ?? null);
  // The session whose turn the user stopped. Its answer stays on screen, so
  // the retry control follows that turn until the next run starts.
  const [stoppedTurnSession, setStoppedTurnSession] = useState<string | null>(null);
  const [btwQuestion, setBtwQuestion] = useState<string | null>(null);
  // Remounting the panel is what starts a different side chat; its question and
  // exchanges deliberately live only for as long as the drawer is open.
  const [btwKey, setBtwKey] = useState(0);
  // `null` is closed; a string is the filter `/tree <text>` opened with.
  const [sessionTreeQuery, setSessionTreeQuery] = useState<string | null>(null);
  // A retry is one click. Its frame starts a run on the server, and a second
  // click lands while that run is still registering, which the runtime answers
  // with "already has a run in progress".
  const [retryPending, setRetryPending] = useState(false);
  const retryPendingRef = useRef(false);
  // A retry the socket refused is held, once, until the reconnect takes it.
  const [retryWaiting, setRetryWaiting] = useState(false);
  const retryWaitTimer = useRef<number | null>(null);
  // Failures this page has already answered with a retry, so a fresh one can be
  // told apart from the row the retry just cleared.
  const dismissedFailures = useRef(new Set<string>());

  useEffect(() => {
    if (oauthLogin.attempt?.phase === 'completed') void hardRefreshProviderModels();
  }, [hardRefreshProviderModels, oauthLogin.attempt?.phase]);

  const session = useChatSessionState({
    selectedProject, selectedSession, ws, sendMessage, newSessionTrigger, processingSessions,
    onSessionIdle, resetStreamingState: clearStreaming, statusCheckSentAtRef,    sessionStore,
    showImagePreviews,
    density: toolOutputDensity,
  });

  const selectAcpAgent = useCallback(async (agentId: string) => {
    if (!selectedProject || !onNavigateToSession || selectedSession || session.currentSessionId) return;
    const release = beginComposerOperation('send');
    if (!release) return;
    try {
      const created = await acpRequest<AcpSession>('/sessions', 'POST', { agentId, cwd: selectedProject.fullPath });
      await queryClient.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
      onNavigateToSession?.('acp:' + created.id);
    } catch (cause) { showErrorToast(cause instanceof Error ? cause.message : 'Could not start agent chat.'); }
    finally { release(); }
  }, [onNavigateToSession, queryClient, selectedProject, selectedSession, session.currentSessionId]);

  const { setCurrentSessionId } = session;
  const locationSessionId = selectedSession?.id ?? session.currentSessionId;
  const sessionLocation = useSessionLocation(locationSessionId);
  // A managed worktree is a git worktree, so it exists only for a repository.
  // The summary is the same query the Environment rail already runs, and it is
  // the only thing here that knows the answer: until it does, or when it says
  // no, the picker stays on the project so the worktree route is never called
  // where it would simply fail.
  const projectGit = useProjectGitSummary(selectedProject?.projectId, Boolean(selectedProject?.projectId), locationSessionId ?? undefined, selectedProject?.fullPath);
  // A managed worktree needs the project directory itself to be the repository
  // root with at least one commit. A plain folder, a `git init` with no commit
  // yet, and a subdirectory of a larger repository all run in the project
  // directory, where a session starts without one.
  const worktreeAvailable = projectGit.state.kind === 'ready' && projectGit.state.summary.worktreeEligible;
  const { preferences } = useUiPreferences();
  const establishSession = useCallback<NonNullable<ChatInterfaceProps['onSessionEstablished']>>((id, context) => {
    setCurrentSessionId(id);
    onSessionEstablished?.(id, context);
    onNavigateToSession?.(id);
  }, [onNavigateToSession, onSessionEstablished, setCurrentSessionId]);

  // GJC's own `/retry`: the runtime removes the failed assistant tail from the
  // resumed conversation and continues the turn that is already there. The app
  // does not send the old user text again, so retrying cannot duplicate the
  // prompt or discard completed tool calls.
  const appendSessionMessage = session.addMessage;
  const { chatMessages: transcriptMessages, dismissMessages } = session;
  const retryFailedTurn = useCallback(() => {
    const sessionId = session.currentSessionId ?? selectedSession?.id ?? null;
    const notice = (content: string) => appendSessionMessage({
      type: 'system', isSystemNotice: true, noticeLevel: 'info', content, timestamp: new Date(),
    });
    if (!sessionId) return;
    if (retryPendingRef.current) return;
    // Retrying sends a frame with no visible body of its own, so every path
    // says something in the transcript: silence read as the command doing
    // nothing at all.
    if (session.isProcessing) {
      notice('Retry is waiting: this turn is still running. Send /retry again once it finishes.');
      return;
    }
    // A disconnected socket used to make this a silent no-op: the frame was
    // dropped and nothing appeared anywhere, so the click looked broken rather
    // than the connection. Say what actually happened.
    retryPendingRef.current = true;
    setRetryPending(true);
    const lastRequest = [...transcriptMessages].reverse().find(message => message.type === 'user');
    const command = typeof lastRequest?.content === 'string' && /^\/(?:handoff|compact)(?:[ \t].*)?$/u.test(lastRequest.content.trim()) ? lastRequest.content.trim() : undefined;
    const send = () => {
      if (sendMessage({ type: 'chat.send', sessionId, content: '', options: { retryLastTurn: true, ...(command ? { retryCommand: command } : {}) } }) === false) return false;
      // The failure that prompted this click has been answered: drop it so the
      // transcript stops showing an error and a Retry for a turn that was sent
      // again. It was a local row, so nothing else ever cleared it.
      const answered = trailingFailureIds(transcriptMessages);
      for (const id of answered) dismissedFailures.current.add(id);
      if (answered.length) dismissMessages(answered);
      notice(command ? `Retrying ${command.split(/\s/u)[0]}.` : 'Retrying the last turn.');
      return true;
    };
    if (send()) return;
    setRetryWaiting(true);
    const deadline = Date.now() + RETRY_CONNECT_WAIT_MS;
    retryWaitTimer.current = window.setInterval(() => {
      const sent = send();
      if (!sent && Date.now() < deadline) return;
      window.clearInterval(retryWaitTimer.current!);
      retryWaitTimer.current = null;
      setRetryWaiting(false);
      if (sent) return;
      retryPendingRef.current = false;
      setRetryPending(false);
      appendSessionMessage({ type: 'error', content: 'Not sent: the chat socket is not connected. Reconnect, then retry.', timestamp: new Date() });
    }, RETRY_POLL_MS);
  }, [appendSessionMessage, dismissMessages, selectedSession?.id, sendMessage, session.currentSessionId, session.isProcessing, transcriptMessages]);

  const clearRetry = useCallback(() => {
    if (retryWaitTimer.current !== null) window.clearInterval(retryWaitTimer.current);
    retryWaitTimer.current = null;
    retryPendingRef.current = false;
    setRetryPending(false);
    setRetryWaiting(false);
  }, []);
  // A retry, held or in flight, belongs to the session it was asked in.
  const retrySessionKey = selectedSession?.id ?? session.currentSessionId ?? null;
  useEffect(() => clearRetry, [clearRetry, retrySessionKey]);
  // A run that started meanwhile leaves nothing for a held retry to do.
  useEffect(() => { if (session.isProcessing && retryWaitTimer.current !== null) clearRetry(); }, [clearRetry, session.isProcessing]);

  const openSideChat = useCallback((question: string) => {
    const trimmed = question.trim();
    if (!trimmed) {
      appendSessionMessage({ type: 'assistant', content: t('btw.usage', { defaultValue: 'Usage: /btw <question>' }), timestamp: Date.now() });
      return;
    }
    if (!(session.currentSessionId || selectedSession?.id)) {
      appendSessionMessage({ type: 'assistant', content: t('btw.noSession', { defaultValue: 'Send a message first: there is no conversation context for a side chat yet.' }), timestamp: Date.now() });
      return;
    }
    setBtwQuestion(trimmed);
    setBtwKey((key) => key + 1);
  }, [appendSessionMessage, selectedSession?.id, session.currentSessionId, t]);

  const handoffSideChat = useCallback((exchanges: BtwExchange[]) => {
    const sessionId = session.currentSessionId || selectedSession?.id || null;
    const notice = (content: string, level: 'info' | 'warning' | 'error') => appendSessionMessage({
      type: level === 'error' ? 'error' : 'system', isSystemNotice: level !== 'error', noticeLevel: level, content, timestamp: new Date(),
    });
    if (!sessionId || exchanges.length === 0) {
      notice(t('btw.handoffEmpty', { defaultValue: 'This side chat has no completed answer to hand off.' }), 'error');
      return false;
    }
    if (session.isProcessing) {
      notice(t('btw.handoffBusy', { defaultValue: 'Wait for the current turn to finish, then hand off the side chat.' }), 'warning');
      return false;
    }
    const accepted = sendMessage({
      type: 'chat.send',
      sessionId,
      content: '',
      options: { btwHandoff: exchanges },
    });
    if (accepted === false) {
      notice(t('btw.handoffDisconnected', { defaultValue: 'Not handed off: the chat socket is not connected.' }), 'error');
      return false;
    }
    notice(t('btw.handedOff', { defaultValue: 'Side chat handed off to chat.' }), 'info');
    onSessionProcessing?.(sessionId, { statusText: null, canInterrupt: true });
    setBtwQuestion(null);
    return true;
  }, [appendSessionMessage, onSessionProcessing, selectedSession?.id, sendMessage, session.currentSessionId, session.isProcessing, t]);

  const composer = useChatComposerState({
    ws,
    executionCwd: sessionLocation.data?.cwd,
    projects,
    // The workspace's explicit last choice outranks the browser-wide default.
    // Eligibility is a separate guard: a preference cannot create a worktree
    // in a folder that the server has not confirmed is eligible.
    defaultUseWorktree: preferences.defaultUseWorktree,
    worktreeAvailable,
    selectedProject,
    selectedSession,
    currentSessionId: draftTabId ? null : session.currentSessionId,
    draftTabId,
    gjcModel,
    reasoningEffort,
    isLoading: session.isProcessing,
    canAbortSession: session.canAbortSession,
    tokenBudget: session.tokenBudget,
    // This session's own model, not the standing choice this browser last
    // saved: the telemetry panel names whichever model is on screen.
    telemetryModel: displayModelId(sessionPinnedModel, readSessionFacts(session.sessionState).modelId) ?? null,
    sendMessage,
    sendByCtrlEnter,
    onSessionProcessing,
    onSessionEstablished: establishSession,
    onInputFocusChange,
    onShowSettings,
    scrollToBottom: session.scrollToBottom,
    onLogin: oauthLogin.openLogin,
    onLogout: oauthLogin.openLogout,
    addMessage: session.addMessage,
    chatMessages: session.chatMessages,
    setIsUserScrolledUp: session.setIsUserScrolledUp,
    setPendingPermissionRequests,
    onRetryLastTurn: retryFailedTurn,
    onOpenSideChat: openSideChat,
    onOpenSessionTree: (query) => {
      setSessionTreeQuery(query);
    },
    onGoalCommand,
  });

  useMobileSocketWork(oauthLogin.isOpen || Boolean(composer.attachmentUploadProgress?.size)
    || composer.queuedDrafts.some(draft => !draft.requiresReview || draft.pendingSteer));

  const { allMessagesLoaded, loadAllMessages, revealLoadedMessages } = session;

  // Fetch only user prompts into dialog-local state. Never replace the active
  // chat cache with thousands of unrelated tool and assistant rows on open.
  const treeSessionId = selectedSession?.id ?? session.currentSessionId;
  const treePalette = usePaletteOps();
  const branching = useRef(false);
  const branchFromPrompt = async (prompt: SessionTreePrompt) => {
    if (!treeSessionId || !prompt.entryId || branching.current || !onNavigateToSession) return;
    branching.current = true;
    const ticket = jumpRequest.current;
    try {
      const response = await authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(treeSessionId)}/branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId: prompt.entryId }),
      });
      if (!response.ok) throw new Error('Branch unavailable');
      const { data } = await response.json() as { data?: { sessionId?: string } };
      const created = data?.sessionId;
      if (!created || created === treeSessionId) throw new Error('Missing branch');
      try {
        localStorage.setItem(draftInputKey('', created), prompt.content);
      } catch {
        showErrorToast('Branch created, but the prompt could not be saved as a draft.');
      }
      await treePalette.refreshProjects();
      if (ticket === jumpRequest.current) onNavigateToSession(created);
    } catch {
      showErrorToast('Could not open this branch. Your original conversation is unchanged.');
    } finally {
      branching.current = false;
    }
  };
  const treeOpen = sessionTreeQuery !== null;
  const [treeAttempt, setTreeAttempt] = useState(0);
  const [treeIndex, setTreeIndex] = useState<{ id: string; prompts: SessionTreePrompt[]; failed: boolean } | null>(null);
  useEffect(() => {
    if (!treeOpen || !treeSessionId) return;
    const controller = new AbortController();
    setTreeIndex(null);
    void authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(treeSessionId)}/prompts`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.json() as { data?: NormalizedMessage[] };
        if (!Array.isArray(body.data)) throw new Error('Invalid prompt index');
        if (!controller.signal.aborted) setTreeIndex({ id: treeSessionId, prompts: sessionTreePrompts(normalizedToChatMessages(body.data), getIntrinsicMessageKey), failed: false });
      })
      .catch(() => { if (!controller.signal.aborted) setTreeIndex({ id: treeSessionId, prompts: [], failed: true }); });
    return () => controller.abort();
  }, [treeOpen, treeSessionId, treeAttempt]);
  const currentTreeIndex = treeIndex?.id === treeSessionId ? treeIndex : null;
  const treePrompts = useMemo(() => {
    if (!treeOpen) return [];
    const prompts = [...(currentTreeIndex?.prompts ?? [])];
    const seen = new Set(prompts.map(prompt => prompt.anchor));
    for (const prompt of sessionTreePrompts(session.chatMessages, getIntrinsicMessageKey)) {
      if (!seen.has(prompt.anchor)) { seen.add(prompt.anchor); prompts.push({ ...prompt, position: prompts.length + 1 }); }
    }
    return prompts;
  }, [treeOpen, currentTreeIndex, session.chatMessages]);

  /**
   * Scroll a chosen prompt into view, loading the rest of a long transcript
   * first. The pane renders a window of the conversation, so a prompt older
   * than that window has no element to scroll to until the full history is
   * requested; the retry loop waits for it to render.
   */
  const jumpRequest = useRef(0);
  useEffect(() => {
    const requests = jumpRequest;
    requests.current++;
    return () => { requests.current++; };
  }, [treeSessionId]);
  const jumpToPrompt = useCallback(async (anchor: string) => {
    const ticket = ++jumpRequest.current;
    const selector = `[data-message-anchor="${anchor.replace(/["\\]/gu, '\\$&')}"]`;
    const element = await revealMessageAnchor({
      selector,
      root: () => session.scrollContainerRef.current,
      isCurrent: () => ticket === jumpRequest.current,
      load: async () => {
        revealLoadedMessages();
        if (!session.scrollContainerRef.current?.querySelector(selector) && !allMessagesLoaded) await loadAllMessages();
        if (ticket === jumpRequest.current) revealLoadedMessages();
      },
    });
    if (ticket !== jumpRequest.current) return;
    if (!element) { showErrorToast('Could not load the selected message. Please try again.'); return; }
    flashTreeMessageBubble(element);
  }, [allMessagesLoaded, loadAllMessages, revealLoadedMessages, session.scrollContainerRef]);

  // Stop is offered by the composer's button and by Escape; both are routed
  // through here so the transcript can offer the retry control for the turn
  // the user stopped, exactly as /retry does.
  const abortSession = composer.handleAbortSession;
  const requestAbort = useCallback(() => {
    if (session.canAbortSession) setStoppedTurnSession(session.currentSessionId ?? selectedSession?.id ?? null);
    abortSession();
  }, [abortSession, selectedSession?.id, session.canAbortSession, session.currentSessionId]);

  // A stopped turn stays retryable until the next run starts: from then on the
  // transcript's tail belongs to that run, not to the turn that was stopped.
  const wasProcessingRef = useRef(session.isProcessing);
  useEffect(() => {
    if (session.isProcessing && !wasProcessingRef.current) setStoppedTurnSession(null);
    wasProcessingRef.current = session.isProcessing;
  }, [session.isProcessing]);

  // Typing with nothing focused is meant for the conversation. Without this the
  // keystroke went to whichever field held focus last - in practice the sidebar
  // conversation filter - so the message was never written.
  useEffect(() => {
    const focusComposer = (event: KeyboardEvent) => {
      if (!composer.textareaRef.current) return;
      if (!shouldFocusComposer(event, hasOpenDialog())) return;
      composer.textareaRef.current.focus();
    };
    document.addEventListener('keydown', focusComposer);
    return () => document.removeEventListener('keydown', focusComposer);
  }, [composer.textareaRef]);


  // "New work item" while a fresh conversation is already on screen changes
  // nothing visible — same project, same composer — so the click reads as
  // dead. The state reset happens in the session-state hook; here the click
  // also lands the cursor in the box, which is the only feedback that state
  // can offer.
  const previousFocusTrigger = useRef(newSessionTrigger ?? 0);
  useEffect(() => {
    if ((newSessionTrigger ?? 0) === previousFocusTrigger.current) return;
    previousFocusTrigger.current = newSessionTrigger ?? 0;
    composer.textareaRef.current?.focus();
  }, [composer.textareaRef, newSessionTrigger]);
  useEffect(() => {
    const prior = reasoningSessionRef.current;
    const selected = selectedSession?.id ?? null;
    // Leaving a session drops the level its run reported, not the user's own
    // choice: the composer sends its effort with every message, so what it
    // shows for the next session is the standing choice, not "Default".
    if (prior && prior !== selected) setReasoningEffort(readReasoningEffort());
    reasoningSessionRef.current = selected;
  }, [selectedSession?.id]);

  const chooseReasoningEffort = useCallback((value: ReasoningEffort) => {
    rememberReasoningEffort(value);
    setReasoningEffort(value);
  }, []);

  useEffect(() => {
    const serverValue = session.sessionState?.thinkingLevel;
    if (typeof serverValue === 'string' && isReasoningEffort(serverValue)) setReasoningEffort(serverValue);
  }, [session.sessionState?.thinkingLevel]);

  const reconnectChat = useCallback(async () => {
    if (!selectedProject || !selectedSession) return;
    await sessionStore.refreshFromServer(selectedSession.id);
    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{ sessionId: selectedSession.id, ...sessionStore.getReplayCursor(selectedSession.id), ...pendingSteerRequest(selectedSession.id) }],
    });
  }, [selectedProject, selectedSession, sendMessage, sessionStore]);

  useChatRealtimeHandlers({
    subscribe,
    provider: 'gjc',
    selectedSession,
    currentSessionId: session.currentSessionId,
    setTokenBudget: session.setTokenBudget,
    setSessionState: session.setSessionState,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    streamTimerRef,
    accumulatedStreamRef,
    statusCheckSentAtRef,
    onSessionProcessing,
    onSessionIdle,
    onWebSocketReconnect: reconnectChat,
    onSteerResult: composer.resolveSteerResult,
    sessionStore,
  });

  useEscapeToAbort(session.canAbortSession, requestAbort);

  useEffect(() => clearStreaming, [clearStreaming]);

  const permissionContextValue = useMemo(() => ({
    pendingPermissionRequests,
    handlePermissionDecision: composer.handlePermissionDecision,
  }), [composer.handlePermissionDecision, pendingPermissionRequests]);

  const contextSessionId = draftTabId || isHistoricalNonGjcReadOnlySession(selectedSession)
    ? null : selectedSession?.id ?? session.currentSessionId;
  const contextPreview = useSessionContextPreview(contextSessionId, session.isProcessing);
  const projectedSessionState = useMemo(() => projectSessionContext({
    reported: session.sessionState,
    selection: sessionPinnedModel || gjcModel,
    catalog: providerModelCatalog.gjc,
    preview: contextPreview,
    running: session.isProcessing,
    fresh: !selectedSession && !session.currentSessionId,
  }), [session.sessionState, sessionPinnedModel, gjcModel, providerModelCatalog.gjc, contextPreview, session.isProcessing, selectedSession, session.currentSessionId]);

  const sessionStatusSnapshot = useMemo<SessionStatusSnapshot>(() => {
    const reported = readSessionFacts(projectedSessionState);
    const fallbackModel = displayModelId(gjcModel);
    return {
      ...reported,
      sessionId: session.currentSessionId ?? selectedSession?.id ?? null,
      modelId: displayModelId(sessionPinnedModel, reported.modelId, fallbackModel),
      thinkingLevel: reported.thinkingLevel ?? reasoningEffort,
      tokens: readTokenTotals(session.tokenBudget),
      activity: {
        running: session.isProcessing,
        statusText: typeof session.sessionActivity?.statusText === 'string' ? session.sessionActivity.statusText : null,
        queued: composer.queuedDrafts.length,
      },
    };
  }, [
    composer.queuedDrafts.length, gjcModel, reasoningEffort, selectedSession?.id,
    session.currentSessionId, session.isProcessing, session.sessionActivity?.statusText,
    projectedSessionState, session.tokenBudget, sessionPinnedModel,
  ]);
  usePublishSessionStatus(sessionStatusSnapshot);

  // The run's progress has one home, the transcript: the running turn's work
  // block (or, at detailed density, a bare running row) reads this. Memoized so
  // that typing does not re-render the memoized transcript.
  const activityStatusText = session.sessionActivity?.statusText;
  const awaitingInput = Boolean(session.sessionActivity?.awaitingInput) || pendingPermissionRequests.length > 0;
  const liveActivity = useMemo(() => session.isProcessing
    ? deriveLiveActivity(session.chatMessages, { statusText: activityStatusText, awaitingInput })
    : null, [activityStatusText, awaitingInput, session.chatMessages, session.isProcessing]);

  const historicalSession = isHistoricalNonGjcReadOnlySession(selectedSession);
  const showLanding = !historicalSession
    && !selectedSession
    && !session.currentSessionId
    && session.chatMessages.length === 0;
  // The retry control follows the turn's failure, so notices the app appended
  // after it - "Retrying the last turn.", or a run's own completion note - must
  // not hide it. The first row that is not a notice is what the control reads,
  // and an empty or retried-out run still leaves the failure it came from.
  let lastOutcome: (typeof session.chatMessages)[number] | undefined;
  for (let index = session.chatMessages.length - 1; index >= 0; index -= 1) {
    const message = session.chatMessages[index];
    if (!message) continue;
    if (message.isSystemNotice === true && message.noticeLevel !== 'error') continue;
    lastOutcome = message;
    break;
  }
  const endsInFailure = isFailureMessage(lastOutcome);

  // A retry stops taking clicks once one is in flight. It resumes when the run
  // it started reports in, or when the runtime answers with a fresh failure
  // that deserves its own Retry; the timer covers a frame that never settles.
  useEffect(() => {
    if (!retryPending || retryWaiting) return;
    const failedAgain = endsInFailure
      && Boolean(lastOutcome?.id)
      && !dismissedFailures.current.has(String(lastOutcome?.id));
    if (!session.isProcessing && !failedAgain) return;
    retryPendingRef.current = false;
    setRetryPending(false);
  }, [endsInFailure, lastOutcome, retryPending, retryWaiting, session.isProcessing]);

  useEffect(() => {
    if (!retryPending || retryWaiting) return;
    const timer = window.setTimeout(() => {
      retryPendingRef.current = false;
      setRetryPending(false);
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, [retryPending, retryWaiting]);

  // A stopped turn has no failure row, but /retry still applies to it: the
  // tail offers the same control a failed turn shows, and both run
  // `retryFailedTurn`, so the command and the button cannot drift apart.
  const stoppedTurnKey = session.currentSessionId ?? selectedSession?.id ?? null;
  const retryStoppedTurn = !historicalSession && !endsInFailure && !session.isProcessing
    && stoppedTurnSession !== null && stoppedTurnSession === stoppedTurnKey
    ? retryFailedTurn
    : undefined;

  if (!selectedProject) {
    return <ProjectSelectionNotice text={t('projectSelection.startChatWithProvider', {
      provider: 'Gajae Code',
      defaultValue: 'Select a project to start chatting with {{provider}}',
    })} />;
  }

  const chatMode = isChatProject(selectedProject);
  const composerNode = (
    <ComposerSurface
      composerFrozen={composer.composerFrozen}
      chatMode={chatMode}
      voiceOwnerKey={JSON.stringify([selectedProject.projectId, selectedSession?.id || session.currentSessionId || null])}
      draftPersistence={composer.draftPersistence}
      onRetryDraftPersistence={composer.retryDraftPersistence}
      pendingPermissionRequests={pendingPermissionRequests}
      handlePermissionDecision={composer.handlePermissionDecision}
      isLoading={session.isProcessing}
      onAbortSession={requestAbort}
      sessionState={projectedSessionState}
      onShowTokenUsage={composer.showCostModal}
      onSubmit={composer.handleSubmit}
      scheduleSessionId={selectedSession?.id ?? session.currentSessionId ?? undefined}
      onScheduleSessionNeeded={composer.ensureSessionForSchedule}
      onScheduleSent={(scheduledPrompt) => {
        const draft = [composer.input, ...composer.pastedTextBlocks.map(block => block.text)].filter(Boolean).join('\n\n');
        // Keep any new edits made during the async schedule request.
        if (draft !== scheduledPrompt) return;
        composer.setInput('');
        for (const block of composer.pastedTextBlocks) composer.removePastedText(block.id);
      }}
      onSteer={composer.handleSteer}
      isDragActive={composer.isDragActive}
      sessionPinnedModel={sessionPinnedModel}
      sessionLocationControl={!chatMode && (worktreeAvailable || locationSessionId)
        ? <SessionWorktreePicker value={composer.useWorktree} onChange={composer.setUseWorktree} sessionId={locationSessionId} location={sessionLocation.data} disabled={session.isProcessing} />
        : null}
      queuedDrafts={composer.queuedDrafts}
      autoCompacting={/auto context-full maintenance|auto-compaction|auto compaction/iu.test(session.sessionActivity?.statusText ?? '')}
      onEditQueuedDraft={composer.editQueuedDraft}
      onEditServerQueuedMessage={composer.editServerQueuedMessage}
      onDeleteQueuedDraft={composer.deleteQueuedDraft}
      onMoveQueuedDraft={composer.moveQueuedDraft}
      pastedTextBlocks={composer.pastedTextBlocks}
      onUpdatePastedText={composer.updatePastedText}
      onRemovePastedText={composer.removePastedText}
      attachedImages={composer.attachedImages}
      attachmentUploadProgress={composer.attachmentUploadProgress}
      onRemoveImage={(index) => composer.setAttachedImages((images) => images.filter((_, imageIndex) => imageIndex !== index))}
      attachmentNotice={composer.attachmentNotice}
      onDismissAttachmentNotice={composer.dismissAttachmentNotice}
      showFileDropdown={!chatMode && composer.showFileDropdown}
      fileMentionStatus={composer.fileMentionStatus}
      filteredFiles={composer.filteredFiles}
      showMoveDropdown={!chatMode && composer.showMoveDropdown}
      moveSuggestions={composer.moveSuggestions}
      selectedMoveIndex={composer.selectedMoveIndex}
      onSelectMoveFolder={composer.selectMoveFolder}
      selectedFileIndex={composer.selectedFileIndex}
      onSelectFile={composer.selectFile}
      recognizedCommands={composer.slashCommands}
      filteredCommands={composer.filteredCommands}
      skillCommands={composer.skillCommands}
      selectedCommandIndex={composer.selectedCommandIndex}
      onCommandSelect={composer.handleCommandSelect}
      onCloseCommandMenu={composer.resetCommandMenuState}
      isCommandMenuOpen={!chatMode && composer.showCommandMenu}
      frequentCommands={composer.commandQuery ? [] : composer.frequentCommands}
      getRootProps={composer.getRootProps}
      getInputProps={composer.getInputProps}
      openImagePicker={composer.openImagePicker}
      inputHighlightRef={composer.inputHighlightRef}
      renderInputWithMentions={composer.renderInputWithMentions}
      textareaRef={composer.textareaRef}
      input={composer.input}
      onVoiceStart={composer.handleVoiceStart}
      voiceRange={composer.voiceRange}
      onVoiceTranscript={composer.handleVoiceTranscript}
      onVoicePartial={composer.handleVoicePartial}
      onVoiceReset={composer.handleVoicePartialReset}
      onInputChange={composer.handleInputChange}
      onTextareaClick={composer.handleTextareaClick}
      onTextareaKeyDown={composer.handleKeyDown}
      onTextareaPaste={composer.handlePaste}
      onTextareaScrollSync={composer.syncInputOverlayScroll}
      onTextareaInput={composer.handleTextareaInput}
      onInputFocusChange={composer.handleInputFocusChange}
      placeholder={t('input.placeholder', { provider: 'Gajae Code' })}
      isTextareaExpanded={composer.isTextareaExpanded}
      sendByCtrlEnter={sendByCtrlEnter}
      modelPreset={gjcModel}
      modelPresetOptions={providerModelCatalog.gjc?.OPTIONS ?? []}
      modelOptions={providerModelCatalog.gjc?.MODELS ?? []}
      acpAgents={acpAgents}
      onSelectAcpAgent={onNavigateToSession && !selectedSession && !session.currentSessionId ? selectAcpAgent : undefined}
      availabilityKnown={Array.isArray(providerModelCatalog.gjc?.MODELS)}
      modelPresetsLoading={providerModelsLoading}
      modelPickerOpenTrigger={composer.modelPickerTrigger}
      onSelectModelPreset={(model) => selectProviderModel('gjc', model, session.currentSessionId || selectedSession?.id || null)}
      reasoningEffort={reasoningEffort}
      onSelectReasoningEffort={chooseReasoningEffort}
      permissions={projectPermissions.permissions}
      onSelectPermissionMode={projectPermissions.setMode}
      permissionsBusy={projectPermissions.isSettingMode}
      isWorkspace={!chatMode && composer.isWorkspace}
      workspaceRootName={selectedProject.displayName}
      workspaceCandidates={composer.workspaceCandidates}
      workspaceTarget={composer.workspaceTargetValue}
      onPickWorkspaceTarget={composer.pickWorkspaceTarget}
    />
  );

  return (
    <PermissionContext.Provider value={permissionContextValue}>
      <div className="flex h-full min-h-0 flex-col">
        {showLanding ? (
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto sm:px-6 sm:pb-[10vh]">
            <div className="flex w-full max-w-184 flex-1 flex-col justify-center px-4 sm:mt-auto sm:flex-none sm:px-0">
              <h1 className="text-center text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                {chatMode ? 'What can I help with?' : t('newSession.greeting', { defaultValue: 'What are we building today?' })}
              </h1>
              <p className="mt-2 mb-8 text-center text-sm text-muted-foreground">
                {chatMode ? 'Ask a question, explore a topic or write something.' : t('newSession.subtitle', { project: selectedProject.displayName, defaultValue: 'Gajae Code is ready to work in {{project}}.' })}
              </p>
            </div>
            <div className="w-full max-w-184 shrink-0 sm:mb-auto">
              {composerNode}
            </div>
          </div>
        ) : (
          <>
            <ChatMessagesPane
              scrollContainerRef={session.scrollContainerRef}
              attachScrollContainer={session.attachScrollContainer}
              preserveScrollPosition={session.isUserScrolledUp && !session.isLoadingSessionMessages}
              isLandingAtTail={session.isLandingAtTail}
              onWheel={session.handleScroll}
              onTouchMove={session.handleScroll}
              isLoadingSessionMessages={session.isLoadingSessionMessages}
              isProcessing={session.isProcessing}
              liveActivity={liveActivity}
              runStartedAt={session.sessionActivity?.startedAt ?? null}
              recognizedCommands={composer.slashCommands}
              chatMessages={session.chatMessages}
              selectedSession={selectedSession}
              currentSessionId={session.currentSessionId}
              provider="gjc"
              isLoadingMoreMessages={session.isLoadingMoreMessages}
              historyLoadError={session.historyLoadError}
              retryOlderMessages={session.retryOlderMessages}
              totalMessages={session.totalMessages}
              visibleMessages={session.visibleMessages}
              loadAllMessages={session.loadAllMessages}
              allMessagesLoaded={session.allMessagesLoaded}
              isLoadingAllMessages={session.isLoadingAllMessages}
              loadAllJustFinished={session.loadAllJustFinished}
              showLoadAllOverlay={session.showLoadAllOverlay}
              retryFailedTurn={endsInFailure ? retryFailedTurn : undefined}
              retryPending={retryPending}
              stoppedTurnRetry={retryStoppedTurn}
              createDiff={session.createDiff}
              onFileOpen={onFileOpen}
              onShowSettings={onShowSettings}
              density={toolOutputDensity}
              showImagePreviews={showImagePreviews}
              selectedProject={selectedProject}
            />
            <div className="relative shrink-0">
              {session.isUserScrolledUp && session.chatMessages.length > 0 && (
                // At the column's trailing edge, as a native chat places it:
                // centred, the button sat on the line being read.
                <div className="pointer-events-none absolute inset-x-0 -top-11 z-20 px-2 sm:px-4">
                  <div className="mx-auto flex max-w-chat justify-end px-2">
                    <button
                      type="button"
                      onClick={session.scrollToBottomAndReset}
                      aria-label={t('input.scrollToBottom', { defaultValue: 'Jump to latest' })}
                      title={t('input.scrollToBottom', { defaultValue: 'Jump to latest' })}
                      className={session.hasNewMessagesBelow
                        ? 'pointer-events-auto flex h-8 items-center gap-1.5 rounded-full border border-primary/30 bg-primary px-3 text-xs font-medium text-primary-foreground shadow-md transition-all duration-200 hover:brightness-110'
                        : 'pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card/90 text-muted-foreground shadow-md backdrop-blur-sm transition-colors duration-150 hover:bg-accent hover:text-foreground'}
                    >
                      {session.hasNewMessagesBelow && <span>{t('input.newMessages', { defaultValue: 'New messages' })}</span>}
                      <ArrowDownIcon className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                </div>
              )}
              {!historicalSession && composerNode}
            </div>
          </>
        )}
      </div>
      <SessionTreeDialog
        open={sessionTreeQuery !== null}
        initialQuery={sessionTreeQuery ?? ''}
        prompts={treePrompts}
        loading={Boolean(treeSessionId) && !currentTreeIndex}
        incomplete={currentTreeIndex?.failed === true}
        onRetry={() => setTreeAttempt(value => value + 1)}
        onClose={() => setSessionTreeQuery(null)}
        onSelect={(prompt) => jumpToPrompt(prompt.anchor)}
        onBranch={!historicalSession && treeSessionId && onNavigateToSession ? branchFromPrompt : undefined}
      />
      <CommandResultModal
        payload={composer.commandModalPayload}
        onClose={composer.closeCommandModal}
        providerModelCatalog={providerModelCatalog}
        providerModelCacheCatalog={providerModelCacheCatalog}
        providerModelsRefreshing={providerModelsRefreshing}
        onHardRefreshProviderModels={hardRefreshProviderModels}
        currentSessionId={session.currentSessionId || selectedSession?.id || null}
        onSelectProviderModel={selectProviderModel}
      />
      {btwQuestion !== null && (
        <BtwPanel
          key={btwKey}
          question={btwQuestion}
          sessionId={session.currentSessionId || selectedSession?.id || null}
          onClose={() => setBtwQuestion(null)}
          onHandoff={handoffSideChat}
        />
      )}
      <OAuthLoginDialog
        open={oauthLogin.isOpen}
        logoutMode={oauthLogin.logoutMode}
        logoutProvider={oauthLogin.logoutProvider}
        loggedOut={oauthLogin.loggedOut}
        onSelectLogoutProvider={oauthLogin.setLogoutProvider}
        onConfirmLogout={oauthLogin.confirmLogout}
        providers={oauthLogin.providers}
        isLoadingProviders={oauthLogin.isLoadingProviders}
        isStarting={oauthLogin.isStarting}
        attempt={oauthLogin.attempt}
        failure={oauthLogin.failure}
        onSelectProvider={oauthLogin.startProvider}
        onSubmitValue={oauthLogin.submitValue}
        onDismiss={oauthLogin.closeLogin}
        onRetry={oauthLogin.retry}
      />
    </PermissionContext.Provider>
  );
}

export default React.memo(ChatInterface);
