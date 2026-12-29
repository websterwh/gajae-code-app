import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ChangeEvent, ClipboardEvent, Dispatch, FormEvent, KeyboardEvent, MouseEvent, MutableRefObject, RefObject, SetStateAction, TouchEvent } from 'react';
import { useDropzone } from 'react-dropzone';
import type { DropEvent } from 'react-dropzone';
import { useTranslation } from 'react-i18next';

import { useSessionTabs } from '../../main-content/SessionTabsContext';
import { isTouchOrMobileDevice } from '../../../hooks/useDeviceSettings';
import { useAppShellStore } from '../../../stores/useAppShellStore';
import { useQuickChatStore } from '../../../stores/useQuickChatStore';
import { usePaletteOps } from '../../../stores/usePaletteOpsStore';
import { beginComposerOperation, finishComposerOperation, invalidateComposerFreeze, isComposerFrozen, isComposerSealed, subscribeComposerFreeze } from '../../../shared/composerFreeze';
import type { MarkSessionProcessing } from '../../../hooks/useSessionProtection';
import type { ChatMessage, PendingPermissionRequest, PermissionDecision, SessionEstablishedContext  } from '../types/types';
import type { LLMProvider, Project, ProjectSession, ProviderModelsCacheInfo } from '../../../types/app';
import { randomUUID } from '../../../utils/uuid';
import { api, authenticatedFetch } from '../../../utils/api';
import { isChatProject } from '../../../../shared/conversationMode';
import { classifyCommandInput, isAutoSendable, parseCommandName } from '../commandDispatchPolicy';
import { findAppUiCommand, runAppUiCommand, type AppUiCommand } from '../appUiCommands';
import { permissionResponseMessage } from '../utils/chatPermissions';
import { draftKeysToClear, readQueuedMessages, reorderQueue, safeLocalStorage, type QueuedSendOptions } from '../utils/chatStorage';
import { queueFollowUpOnServer } from '../utils/queuedMessageSync';
import type { ComposerDraftRepository, ComposerRoute, DurableQueuedDraft } from '../utils/composerDraftStorage';
import { decideQueueFlush } from '../utils/queueFlush';
import { orderedListContinuation } from '../utils/orderedListContinuation';
import type { ComposerAttachmentRejection } from '../utils/composerAttachmentIntake';
import { MAX_COMPOSER_IMAGES, MAX_COMPOSER_IMAGE_BYTES, chooseComposerAttachments, composerFilesFromEvent, partitionComposerAttachments } from '../utils/composerAttachmentIntake';
import { uploadAttachmentFile } from '../utils/uploadAttachments';
import { formatShellRun, type ShellRunOutput } from '../utils/shellRunFormat';
import { decodePastedTextDraft, encodePastedTextDraft, fullPastedText, shouldCollapsePaste } from '../utils/pastedTextDraft';
import { VoiceDraftInsertion, type VoiceRange } from '../utils/voiceDraft';

import { useFileMentions } from './useFileMentions';
import { useWorkspaceRunLocation } from './useWorkspaceRunLocation';
import { useMoveFolderSuggestions } from './useMoveFolderSuggestions';
import { useSlashCommands } from './useSlashCommands';
import { useWorkspaceTarget, type WorkspaceCandidate } from './useWorkspaceTarget';
import { newQueuedDraftId, settleRetainedComposerSteer, useDurableComposerDraft } from './useDurableComposerDraft';

interface UseChatComposerStateArgs { ws?: WebSocket | null; draftTabId?: string | null; draftRepository?: ComposerDraftRepository; executionCwd?: string | null; selectedProject: Project | null; projects?: Project[]; selectedSession: ProjectSession | null; currentSessionId: string | null; gjcModel: string; /**
   * The model this session is actually running (its pin, or what the runtime
   * reported). `gjcModel` is the standing choice this browser last made and
   * follows the user into another chat, so it must not answer "which model is
   * this session on?" - the telemetry panel read it and named a model from a
   * different conversation.
   */
  telemetryModel?: string | null; reasoningEffort?: string; isLoading: boolean; canAbortSession: boolean; tokenBudget: Record<string, unknown> | null; sendMessage: (message: unknown) => boolean | void; sendByCtrlEnter?: boolean; onSessionProcessing?: MarkSessionProcessing; onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void; onInputFocusChange?: (focused: boolean) => void; onShowSettings?: () => void; onLogin?: (providerId?: string) => void; onLogout?: (providerId?: string) => void; onRetryLastTurn?: () => void; onOpenSideChat?: (question: string) => void; onOpenSessionTree?: (query: string) => void; onGoalCommand?: (args: string) => void;
  /**
   * What the run-location picker shows before the user touches it.
   *
   * The global preference is used only without a remembered workspace choice.
   * The caller separately determines eligibility from the server.
   */
  defaultUseWorktree?: boolean; worktreeAvailable?: boolean; chatMessages?: readonly ChatMessage[]; scrollToBottom: () => void; addMessage: (msg: ChatMessage) => void; setIsUserScrolledUp: (isScrolledUp: boolean) => void; setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>; }
interface MentionableFile { name: string; path: string; }
export type ModelCommandData = { current?: { provider?: string; providerLabel?: string; model?: string }; available?: Partial<Record<LLMProvider, string[]>>; availableModels?: string[]; availableOptions?: Array<{ value: string; label?: string; description?: string }>; defaultModel?: string; cache?: ProviderModelsCacheInfo; };
export type CostCommandData = { tokenUsage?: { used?: number; total?: number }; tokenBreakdown?: { input?: number; output?: number }; provider?: string; model?: string; };
export type StatusCommandData = { version?: string; packageName?: string; uptime?: string; model?: string; provider?: string; nodeVersion?: string; platform?: string; pid?: number; memoryUsage?: { rssMb?: number; heapUsedMb?: number; heapTotalMb?: number }; };
export type HelpCommandData = { content?: string; format?: string; commands?: Array<{ name: string; description?: string; namespace?: string }>; };
type CommandModalKind = 'help' | 'models' | 'cost' | 'status';
export type CommandModalPayload = { kind: CommandModalKind; data: HelpCommandData | ModelCommandData | CostCommandData | StatusCommandData; };
export type QueuedDraft = DurableQueuedDraft;

const TURN_START_GRACE = 5000;
const syntheticSubmit = () => ({ preventDefault() {} }) as unknown as FormEvent<HTMLFormElement>;
const steerKey = (sessionId: string, content: string) => JSON.stringify([sessionId, content]);
const shorten = (text: string) => { const compact = text.replace(/\s+/g, ' ').trim(); return compact ? (compact.length > 80 ? `${compact.slice(0, 77)}...` : compact) : null; };
const sessionLabel = (session: ProjectSession | null, input: string) => shorten(String(session?.summary || session?.name || session?.title || '')) || shorten(input);
const resetBox = (setInput: (value: string) => void, value: MutableRefObject<string>, setImages: (files: File[]) => void, resetCommands: () => void, setExpanded: (open: boolean) => void, area: RefObject<HTMLTextAreaElement | null>) => { if (isComposerSealed()) return; setInput(''); value.current = ''; setImages([]); resetCommands(); setExpanded(false); if (area.current) area.current.style.height = 'auto'; };

export function useChatComposerState(args: UseChatComposerStateArgs) {
  const { t } = useTranslation('chat');
  const { ws } = args;
  const { executionCwd, selectedProject, projects, selectedSession, currentSessionId, gjcModel, telemetryModel, reasoningEffort = 'default', isLoading, canAbortSession, tokenBudget, sendMessage, sendByCtrlEnter, onSessionProcessing, onSessionEstablished, onInputFocusChange, onShowSettings, onLogin, onLogout, onRetryLastTurn, onOpenSideChat, onOpenSessionTree, onGoalCommand, chatMessages, scrollToBottom, addMessage, setIsUserScrolledUp, setPendingPermissionRequests, defaultUseWorktree = false, worktreeAvailable = true } = args;
  const projectId = selectedProject?.projectId;
  const conversation = selectedSession?.id || currentSessionId || null;
  const draftConversation = conversation ?? args.draftTabId ?? null;
  const drafts = useDurableComposerDraft(projectId, draftConversation, args.draftRepository);
  const composerFrozen = useSyncExternalStore(subscribeComposerFreeze, isComposerFrozen, () => false);
  const { input: storedInput, setInput: setStoredInput, images: attachedImages, setImages: setAttachedImages, queue: queuedDrafts, setQueue: setQueuedDrafts, getQueue: restoreQueue, updateQueue, persistence: draftPersistence, ready: draftReady, retryPersistence: retryDraftPersistence } = drafts;
  const { input, blocks: pastedTextBlocks } = decodePastedTextDraft(storedInput);
  const reportDraft = useSessionTabs()?.reportDraft;
  const hasUnsentDraft = Boolean(storedInput.length || attachedImages.length || queuedDrafts.length);
  useLayoutEffect(() => {
    if (!args.draftTabId || draftConversation !== args.draftTabId) return;
    // Report before the provider handles route changes; never assume an
    // unreadable or still-loading stored draft is empty.
    reportDraft?.(args.draftTabId, hasUnsentDraft ? false : draftReady && draftPersistence.phase !== 'error' ? true : undefined);
  }, [args.draftTabId, draftConversation, draftReady, draftPersistence.phase, hasUnsentDraft, reportDraft]);
  const storedInputRef = useRef(storedInput);
  storedInputRef.current = storedInput;
  const updatePastedDraft = useCallback((action: (draft: ReturnType<typeof decodePastedTextDraft>) => ReturnType<typeof decodePastedTextDraft>) => {
    if (isComposerSealed()) return;
    setStoredInput((raw) => {
      const next = encodePastedTextDraft(action(decodePastedTextDraft(raw)));
      storedInputRef.current = next;
      return next;
    });
  }, [setStoredInput]);
  const setInput = useCallback((value: SetStateAction<string>) => {
    updatePastedDraft((draft) => ({ ...draft, input: typeof value === 'function' ? value(draft.input) : value }));
  }, [updatePastedDraft]);
  const replaceInput = useCallback((value: string) => {
    updatePastedDraft(() => ({ input: value, blocks: [] }));
  }, [updatePastedDraft]);
  const updatePastedText = useCallback((id: string, text: string) => {
    updatePastedDraft((draft) => ({ ...draft, blocks: draft.blocks.map((block) => block.id === id ? { ...block, text } : block) }));
  }, [updatePastedDraft]);
  const removePastedText = useCallback((id: string) => {
    updatePastedDraft((draft) => ({ ...draft, blocks: draft.blocks.filter((block) => block.id !== id) }));
  }, [updatePastedDraft]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [isTextareaExpanded, setExpanded] = useState(false);
  const [isInputFocused, setFocused] = useState(false);
  const [commandModalPayload, setModal] = useState<CommandModalPayload | null>(null);
  const { useWorktree, setUseWorktree } = useWorkspaceRunLocation(
    projectId, defaultUseWorktree, worktreeAvailable && !isChatProject(selectedProject),
  );
  const [modelPickerTrigger, setModelPickerTrigger] = useState(0);
  const [queuePulse, setQueuePulse] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputHighlightRef = useRef<HTMLDivElement>(null);
  const composerOwner = JSON.stringify([projectId, draftConversation]);
  const voiceInsertion = useMemo(() => new VoiceDraftInsertion(composerOwner), [composerOwner]);
  const [voicePaint, setVoicePaint] = useState<{ owner: string; range: VoiceRange } | null>(null);
  const voiceRange = voicePaint?.owner === composerOwner ? voicePaint.range : undefined;
  const voiceCaret = useRef<{ owner: string; value: string; position: number } | null>(null);
  const inputRef = useRef(input);
  const liveImages = useRef(attachedImages);
  const lineHeight = useRef<number | null>(null);
  const resized = useRef<string | null>(null);
  const submitRef = useRef<((event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>, queued?: QueuedDraft) => Promise<void>) | null>(null);
  const queueOwner = useRef(composerOwner);
  const queueInFlight = useRef(false);
  /** The session whose turn the user stopped, until they start another one. */
  const abortedTurn = useRef<string | null>(null);
  /**
   * A `/retry` typed while Stop was still settling. To the user the turn ended
   * with the click, so the retry waits for that one last frame instead of
   * landing in the queue Stop deliberately holds closed.
   */
  const retryAfterStop = useRef(false);
  const dispatchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const priorLoading = useRef(isLoading);
  const latestLoading = useRef(isLoading);
  latestLoading.current = isLoading;
  const latestOwner = useRef(composerOwner);
  latestOwner.current = composerOwner;
  const [socketPulse, setSocketPulse] = useState(0);
  useEffect(() => {
    const opened = () => setSocketPulse(value => value + 1);
    ws?.addEventListener('open', opened);
    return () => ws?.removeEventListener('open', opened);
  }, [ws]);
  const priorConversation = useRef(composerOwner);
  const steerWaiting = useRef(new Map<string, Array<{ draft: QueuedDraft; route: ComposerRoute }>>());
  const submissionOwner = useRef<object | null>({});
  const submissionInFlight = useRef<object | null>(null);
  const recoveryNotice = useRef('');
  const storageErrorNotice = useRef('');

  useEffect(() => {
    if (!draftReady || !queuedDrafts.some((item) => item.requiresReview)) return;
    const key = JSON.stringify([composerOwner, queuedDrafts.filter((item) => item.requiresReview).map((item) => item.id)]);
    if (recoveryNotice.current === key) return;
    recoveryNotice.current = key;
    addMessage({ type: 'system', isSystemNotice: true, noticeLevel: 'warning', timestamp: new Date(),
      content: t('input.queue.recoveryNotice', { defaultValue: 'Recovered queued messages are paused to avoid duplicate sending. Use Edit on a queued message, review its text and attachments, then Send. Your current draft is kept when you edit a queued message.' }) });
  }, [addMessage, composerOwner, draftReady, queuedDrafts, t]);
  useEffect(() => {
    if (draftPersistence.phase !== 'error') return;
    const key = JSON.stringify([composerOwner, draftPersistence.reason]);
    if (storageErrorNotice.current === key) return;
    storageErrorNotice.current = key;
    addMessage({ type: 'system', isSystemNotice: true, noticeLevel: 'warning', timestamp: new Date(),
      content: t('input.draftPersistence.failedInline', { reason: draftPersistence.reason ?? 'storage', defaultValue: 'Draft and attachment saving failed ({{reason}}). Your live input is still here. Use Retry draft saving. Keep this window open; do not restart until saving succeeds.' }) });
  }, [addMessage, composerOwner, draftPersistence.phase, draftPersistence.reason, t]);

  useEffect(() => {
    const owner = {};
    submissionOwner.current = owner;
    submissionInFlight.current = null;
    return () => {
      if (submissionOwner.current === owner) submissionOwner.current = null;
    };
  }, [draftConversation, projectId]);
  useEffect(() => { inputRef.current = input; }, [input]);
  useEffect(() => { liveImages.current = attachedImages; }, [attachedImages]);

  const eraseDraft = useCallback((settled?: string | null) => { if (projectId) draftKeysToClear(projectId, draftConversation, settled).forEach((key) => safeLocalStorage.removeItem(key)); }, [draftConversation, projectId]);
  useEffect(() => {
    setAttachmentNotice(null);
    setModal(null);
  }, [draftConversation, projectId]);
  const login = useCallback((provider?: string) => { if (isComposerSealed()) return; resetBox(replaceInput, inputRef, setAttachedImages, () => undefined, setExpanded, textareaRef); eraseDraft(); onLogin?.(provider); }, [eraseDraft, onLogin, setAttachedImages, replaceInput]);
  const palette = usePaletteOps();
  const showCostModal = useCallback(() => { const parts = tokenBudget?.breakdown && typeof tokenBudget.breakdown === 'object' ? tokenBudget.breakdown as Record<string, unknown> : {}; const inTokens = Number(tokenBudget?.inputTokens ?? parts.input); const outTokens = Number(tokenBudget?.outputTokens ?? parts.output); const used = Number(tokenBudget?.used); const total = Number(tokenBudget?.total); const sessionModel = typeof telemetryModel === 'string' ? telemetryModel.trim() : ''; setModal({ kind: 'cost', data: { tokenUsage: { used: Number.isFinite(used) ? used : (Number.isFinite(inTokens) ? inTokens : 0) + (Number.isFinite(outTokens) ? outTokens : 0), total: Number.isFinite(total) ? total : 0 }, ...(Number.isFinite(inTokens) || Number.isFinite(outTokens) ? { tokenBreakdown: { input: Number.isFinite(inTokens) ? inTokens : 0, output: Number.isFinite(outTokens) ? outTokens : 0 } } : {}), provider: typeof tokenBudget?.provider === 'string' ? tokenBudget.provider : 'gjc', model: sessionModel || (typeof tokenBudget?.model === 'string' ? tokenBudget.model : gjcModel) } }); }, [gjcModel, telemetryModel, tokenBudget]);
  // Forking is the SDK's own fork: the server hands back the app session it
  // registered for the successor, so the picker lists it like any other. The
  // answer arrives after a round trip, hence the refresh before opening.
  const forkSession = useCallback(() => {
    if (!conversation) { palette.openSessionPicker(); return; }
    void authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(conversation)}/fork`, { method: 'POST', headers: {}, body: '{}' })
      .then(async (response) => {
        if (!response.ok) return;
        await palette.refreshProjects();
        palette.openSessionPicker();
      })
      .catch(() => undefined);
  }, [conversation, palette]);
  // `/run` is the one app command whose effect happens on the server: it posts
  // the command and renders the answer as the next message, so the transcript
  // keeps the command and its output together.
  const runShellCommand = useCallback((command: string) => {
    if (isComposerSealed()) return;
    const trimmed = command.trim();
    if (!trimmed) {
      addMessage({ type: 'assistant', content: 'Usage: `/run <shell command>` — for example `/run adb connect 127.0.0.1:5555`.', timestamp: Date.now() });
      return;
    }
    const owner = submissionOwner.current;
    if (!owner) return;
    const cwd = selectedProject?.fullPath || selectedProject?.path;
    addMessage({ type: 'user', content: `/run ${trimmed}`, timestamp: new Date() });
    void authenticatedFetch('/api/shell/run', { method: 'POST', headers: {}, body: JSON.stringify({ command: trimmed, ...(cwd ? { cwd } : {}) }) })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: unknown };
        if (submissionOwner.current !== owner) return;
        if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`);
        const result = payload.data as ShellRunOutput | undefined;
        if (!result || typeof result.output !== 'string') throw new Error('The server did not return a result.');
        addMessage({ type: 'assistant', content: formatShellRun(result), timestamp: Date.now() });
      })
      .catch((error: unknown) => {
        if (submissionOwner.current !== owner) return;
        addMessage({ type: 'error', content: `/run failed: ${error instanceof Error ? error.message : 'unknown error'}`, timestamp: Date.now() });
      });
  }, [addMessage, selectedProject]);
  // `/rename` is the sidebar's rename without the inline editor: the same
  // endpoint the row's editor posts to, then the projects query so the sidebar
  // and the header both show the new title instead of the old one.
  const renameSession = useCallback((title: string) => {
    if (isComposerSealed()) return;
    const trimmed = title.trim();
    if (!trimmed) {
      addMessage({ type: 'assistant', content: 'Usage: `/rename <new title>` — for example `/rename Fix adb pairing`.', timestamp: Date.now() });
      return;
    }
    const target = selectedSession?.id || currentSessionId;
    if (!target) {
      addMessage({ type: 'assistant', content: 'Send a message first: there is no conversation to rename here yet.', timestamp: Date.now() });
      return;
    }
    void api.renameSession(target, trimmed)
      .then(async (response) => {
        if (!response.ok) throw new Error(`Request failed (${response.status})`);
        useAppShellStore.getState().setSelectedSession((session) => session && session.id === target ? { ...session, summary: trimmed } : session);
        await palette.refreshProjects();
      })
      .catch((error: unknown) => {
        addMessage({ type: 'error', content: `/rename failed: ${error instanceof Error ? error.message : 'unknown error'}`, timestamp: Date.now() });
      });
  }, [addMessage, currentSessionId, palette, selectedSession?.id]);
  // `/move` is the CLI's relocation: the same session (id, transcript and
  // history) is repointed at another folder, so the next turn and the sidebar
  // both follow it. The server owns the SDK move and the row update.
  const moveSession = useCallback((folder: string) => {
    if (isComposerSealed()) return;
    const trimmed = folder.trim();
    if (!trimmed) {
      addMessage({ type: 'assistant', content: 'Usage: `/move <folder>` — for example `/move /workspace/other-project`.', timestamp: Date.now() });
      return;
    }
    const target = selectedSession?.id || currentSessionId;
    if (!target) {
      addMessage({ type: 'assistant', content: 'Send a message first: there is no conversation to move here yet.', timestamp: Date.now() });
      return;
    }
    void api.moveSession(target, trimmed)
      .then(async (response) => {
        const payload = await response.json().catch(() => ({})) as { data?: { projectPath?: unknown; project?: Project }; error?: string | { message?: string } };
        if (!response.ok) {
          const error = payload.error;
          throw new Error(typeof error === 'string' ? error : error?.message ?? `Request failed (${response.status})`);
        }
        const movedTo = typeof payload.data?.projectPath === 'string' ? payload.data.projectPath : trimmed;
        addMessage({ type: 'assistant', content: `Session moved to ${movedTo}.`, timestamp: Date.now() });
        await palette.refreshProjects();
        if (payload.data?.project && useAppShellStore.getState().selectedSession?.id === target) {
          useAppShellStore.getState().setSelectedProject(payload.data.project);
          useAppShellStore.getState().setSelectedSession({ ...selectedSession, id: target, __provider: 'gjc', __projectId: payload.data.project.projectId });
        }
      })
      .catch((error: unknown) => {
        addMessage({ type: 'error', content: `/move failed: ${error instanceof Error ? error.message : 'unknown error'}`, timestamp: Date.now() });
      });
  }, [addMessage, currentSessionId, palette, selectedSession]);
  const applyAppCommand = useCallback((command: AppUiCommand, commandArgs = '') => { if (isComposerSealed()) return; if (isChatProject(selectedProject) && ['move-session','run-shell-command','run-mempalace','open-goal-controls'].includes(command.actionId)) return; return runAppUiCommand(command, { openSessionPicker: palette.openSessionPicker, startNewChat: palette.startNewChat, openSettings: () => onShowSettings ? onShowSettings() : palette.openSettings(), openMemorySettings: () => palette.openSettings('memory'), runMempalace: (args: string) => runShellCommand(`mempalace ${args}`), openModelPicker: () => setModelPickerTrigger((n) => n + 1), openCostModal: showCostModal, forkSession, retryLastTurn: () => onRetryLastTurn?.(), runShellCommand, renameSession, moveSession, openSideChat: (question: string) => onOpenSideChat?.(question), openSessionTree: (query: string) => onOpenSessionTree?.(query), openGoalControls: (commandArgs: string) => onGoalCommand?.(commandArgs) }, commandArgs); }, [forkSession, moveSession, onGoalCommand, onOpenSessionTree, onOpenSideChat, onRetryLastTurn, onShowSettings, palette, renameSession, runShellCommand, selectedProject, showCostModal]);

  const { slashCommands, slashCommandsCount, filteredCommands, frequentCommands, commandQuery, showCommandMenu, selectedCommandIndex, resetCommandMenuState, handleCommandSelect, handleToggleCommandMenu, handleCommandInputChange, handleCommandMenuKeyDown } = useSlashCommands({ selectedProject, executionCwd, provider: 'gjc', sessionId: conversation, input, setInput, textareaRef, onLoginCommand: login, onAppCommand: (command) => { const app = findAppUiCommand(command.name); if (app) applyAppCommand(app); } });
  const { showFileDropdown, fileMentionStatus, filteredFiles, selectedFileIndex, renderInputWithMentions, selectFile, setCursorPosition, handleFileMentionsKeyDown } = useFileMentions({ selectedProject, executionCwd, sessionId: conversation, input, setInput, textareaRef });
  useLayoutEffect(() => {
    const pending = voiceCaret.current;
    if (!pending) return;
    voiceCaret.current = null;
    const textarea = textareaRef.current;
    // React assigns the controlled value before this effect, which otherwise
    // leaves the browser caret at the end. Consume once so a later click or
    // session switch cannot reapply an old dictation position or steal focus.
    if (!textarea || pending.owner !== composerOwner || pending.value !== input || textarea.value !== input) return;
    textarea.setSelectionRange(pending.position, pending.position);
    setCursorPosition(pending.position);
  });
  // `/move` takes a folder, so typing it lists the folders and workspaces the argument can be.
  const { showSuggestions: showMoveDropdown, suggestions: moveSuggestions, selectedIndex: selectedMoveIndex, selectSuggestion: selectMoveFolder, handleMoveSuggestionsKeyDown } = useMoveFolderSuggestions({ input, setInput, basePath: executionCwd ?? selectedProject?.fullPath ?? null, workspaces: projects });
  const clearComposer = useCallback(() => { setAttachmentNotice(null); resetBox(replaceInput, inputRef, setAttachedImages, resetCommandMenuState, setExpanded, textareaRef); }, [resetCommandMenuState, setAttachedImages, replaceInput]);

  // Permissions are deliberately absent here: the policy is the project's, read
  // by the server when the run starts, so nothing the browser sends can widen it.
  const optionsFor = useCallback((text: string): QueuedSendOptions => ({ model: gjcModel, effort: reasoningEffort, sessionSummary: sessionLabel(selectedSession, text) }), [gjcModel, reasoningEffort, selectedSession]);
  const [attachmentUploadProgress, setAttachmentUploadProgress] = useState<Map<File, number> | null>(null);
  const eagerUploadsRef = useRef<Map<File, {
    controller: AbortController;
    promise: Promise<unknown>;
    status: 'uploading' | 'done' | 'error';
    record?: unknown;
  }>>(new Map());
  const setFileProgress = useCallback((file: File, percent: number | null) => {
    setAttachmentUploadProgress((prev) => {
      if (percent === null) {
        if (!prev || !prev.has(file)) return prev;
        const next = new Map(prev);
        next.delete(file);
        return next.size > 0 ? next : null;
      }
      const next = new Map(prev ?? []);
      next.set(file, percent);
      return next;
    });
  }, []);
  const startFileUpload = useCallback((file: File) => {
    const controller = new AbortController();
    const entry: {
      controller: AbortController;
      promise: Promise<unknown>;
      status: 'uploading' | 'done' | 'error';
      record?: unknown;
    } = { controller, promise: Promise.resolve(), status: 'uploading' };
    setFileProgress(file, 0);
    entry.promise = uploadAttachmentFile(
      file,
      (_f, percent) => setFileProgress(file, percent),
      controller.signal,
    ).then((record) => {
      entry.status = 'done';
      entry.record = record;
      setFileProgress(file, null);
      return record;
    }, (error) => {
      entry.status = 'error';
      setFileProgress(file, null);
      throw error;
    });
    eagerUploadsRef.current.set(file, entry);
    return entry;
  }, [setFileProgress]);
  useEffect(() => {
    const currentFiles = new Set(attachedImages);
    for (const [file, entry] of eagerUploadsRef.current) {
      if (!currentFiles.has(file)) {
        entry.controller.abort();
        eagerUploadsRef.current.delete(file);
        setFileProgress(file, null);
      }
    }
    for (const file of attachedImages) {
      if (!eagerUploadsRef.current.has(file)) {
        const entry = startFileUpload(file);
        void entry.promise.catch(() => {});
      }
    }
  }, [attachedImages, setFileProgress, startFileUpload]);
  useEffect(() => () => {
    for (const entry of eagerUploadsRef.current.values()) entry.controller.abort();
    eagerUploadsRef.current.clear();
  }, []);
  const upload = useCallback(async (files: File[], _trackProgress = false) => {
    if (!files.length) return [];
    return Promise.all(files.map((file) => {
      const existing = eagerUploadsRef.current.get(file);
      if (existing?.status === 'done') return Promise.resolve(existing.record);
      if (existing?.status === 'uploading') return existing.promise;
      return startFileUpload(file).promise;
    }));
  }, [startFileUpload]);
  const workspaceTarget = useWorkspaceTarget({ selectedProject, selectedSession, currentSessionId, input });
  const { resolveForSend } = workspaceTarget;
  // A workspace root (e.g. `~/Projects`) never hosts a session itself: the
  // resolved child repo becomes the session's project, and it is what the
  // caller (ChatInterface's `establishSession`) registers into the sidebar.
  const descend = useCallback(async (target: WorkspaceCandidate): Promise<Project> => { const response = await authenticatedFetch(`/api/projects/${encodeURIComponent(selectedProject!.projectId)}/descend`, { method: 'POST', body: JSON.stringify({ path: target.path }) }); if (!response.ok) { const body = await response.json().catch(() => ({})) as { error?: string | { message?: string } }; const error = body.error; throw new Error(typeof error === 'string' ? error : error?.message ?? `Failed to switch to ${target.name} (${response.status})`); } return (await response.json())?.data as Project; }, [selectedProject]);
  const allocate = useCallback(async (summary: string | null, text: string, isCurrent: () => boolean): Promise<{ id: string; context?: SessionEstablishedContext } | null> => {
    // A pending quick chat takes precedence over the previous run's retained
    // currentSessionId while the new-chat navigation settles.
    const activeQuickChat = useQuickChatStore.getState().quickChat;
    const startsQuickChat = Boolean(activeQuickChat
      && !activeQuickChat.sessionId
      && !selectedSession
      && activeQuickChat.projectId === selectedProject?.projectId);
    let id = startsQuickChat ? null : selectedSession ? (selectedSession.__provider === 'gjc' ? selectedSession.id : null) : currentSessionId;
    if (id) return { id };
    const startsChat = isChatProject(selectedProject);
    const target = startsQuickChat || startsChat ? null : await resolveForSend(text);
    if (!isCurrent()) return null;
    const project = target ? await descend(target) : selectedProject;
    if (!isCurrent()) return null;
    // The quick-chat route allocates the session and its disposable folder in
    // one step; the worktree route allocates the session and its managed
    // checkout. The ordinary route binds the session to the project itself.
    // All return the same `sessionId`, so nothing downstream branches on this.
    const response = await authenticatedFetch(
      startsQuickChat ? '/api/providers/quick-chat-sessions'
        : startsChat ? '/api/providers/chat-sessions'
        : useWorktree ? '/api/providers/worktree-sessions'
          : '/api/providers/sessions',
      { method: 'POST', body: JSON.stringify({ provider: 'gjc', projectPath: project?.fullPath || project?.path || '' }) },
    );
    const body = (await response.json().catch(() => ({}))) as {
      data?: { sessionId?: unknown; project?: Project };
      error?: string | { message?: string };
    };
    if (!response.ok) {
      throw new Error(typeof body.error === 'string' ? body.error : body.error?.message ?? `Failed to create session (${response.status})`);
    }
    id = typeof body.data?.sessionId === 'string' ? body.data.sessionId : null;
    if (!id) throw new Error('no session id returned.');
    // A quick chat is filed under the disposable folder the server just made.
    // Filing it under `selectedProject` is what made it reappear in the last
    // workspace when the user reopened it.
    const establishedProject = startsQuickChat || startsChat ? body.data?.project : project;
    if (!establishedProject) throw new Error('no project returned.');
    return {
      id,
      context: { provider: 'gjc', project: establishedProject, summary, ...(startsQuickChat ? { quickChat: true } : {}) },
    };
  }, [currentSessionId, descend, resolveForSend, selectedProject, selectedSession, useWorktree]);

  const handleSubmit = useCallback(async (event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>, queued?: QueuedDraft) => {
    event.preventDefault(); const submittedDraft = storedInputRef.current;
    const text = queued?.content ?? fullPastedText({ ...decodePastedTextDraft(submittedDraft), input: inputRef.current }); if (!text.trim() || !selectedProject) return;
    if (isComposerFrozen()) return;
    if (!draftReady) {
      if (draftPersistence.phase === 'error') {
        const owner = submissionOwner.current;
        const recovered = await retryDraftPersistence();
        if (submissionOwner.current === owner) addMessage({ type: 'system', isSystemNotice: true, noticeLevel: recovered ? 'info' : 'warning', content: recovered ? t('input.draftPersistence.recoveredRetry', { defaultValue: 'Draft saving recovered. Review your input and attachments, then press Send again.' }) : t('input.draftPersistence.recoveryStillFailed', { defaultValue: 'Draft recovery still failed. Your live input and existing stored data have been kept.' }), timestamp: new Date() });
      } else addMessage({ type: 'error', content: t('input.draftPersistence.recoveryNotReady', { defaultValue: 'Draft recovery is not ready. Your input has been kept; retry after recovery completes.' }), timestamp: new Date() });
      return;
    }
    if (queued && (!isAutoSendable(classifyCommandInput(text)) || latestLoading.current || abortedTurn.current === conversation)) return;
    const sendOptions = queued?.options ?? optionsFor(text);
    const files = queued?.images ?? attachedImages;
    const signIn = /^\/login(?:\s+(.*))?$/.exec(text.trim()); if (signIn) { login(signIn[1]?.trim() || undefined); resetCommandMenuState(); return; }
    const signOut = /^\/logout(?:\s+(.*))?$/i.exec(text.trim());
    if (signOut) { clearComposer(); eraseDraft(); onLogout?.(signOut[1]?.trim() || undefined); return; }
    const disposition = classifyCommandInput(text);
    if (isChatProject(selectedProject) && disposition.kind === 'app-action' && ['move-session','run-shell-command','run-mempalace','open-goal-controls'].includes(disposition.command.actionId)) {
      addMessage({ type: 'error', content: 'This command is available in Code mode only.', timestamp: new Date() });
      return;
    }
    if (disposition.kind === 'app-action') {
      const commandArgs = parseCommandName(text)?.args ?? '';
      // Moving the session changes its execution directory; wait for the
      // current turn to finish rather than mutating the active runtime.
      if (isLoading && disposition.command.actionId === 'move-session') {
        addMessage({ type: 'system', isSystemNotice: true, noticeLevel: 'info', content: t('input.commandRequiresIdle', { defaultValue: 'This command requires an idle session. Wait for the current turn to finish or stop it, then send the command again.' }), timestamp: new Date() });
        return;
      }
      clearComposer();
      eraseDraft();
      // A /retry typed while Stop is settling must run after that stop.
      if (disposition.command.actionId === 'retry-last-turn' && isLoading && abortedTurn.current !== null && abortedTurn.current === conversation) {
        retryAfterStop.current = true;
        return;
      }
      applyAppCommand(disposition.command, commandArgs);
      return;
    }
    if (disposition.kind === 'notice') {
      clearComposer();
      eraseDraft();
      addMessage({ type: 'assistant', content: disposition.text, timestamp: Date.now() });
      return;
    }
    if (isLoading) {
      if (queued) return;
      // The websocket runtime accepts only one active turn per session.
      // Do not send a slash command as steering prose or stash it to execute
      // unexpectedly later. Preserve the typed command for an explicit retry.
      if (disposition.kind === 'command') {
        addMessage({ type: 'system', isSystemNotice: true, noticeLevel: 'info', content: t('input.commandRequiresIdle', { defaultValue: 'This command requires an idle session. Wait for the current turn to finish or stop it, then send the command again.' }), timestamp: new Date() });
        return;
      }
      queueOwner.current = composerOwner;
      const requestId = randomUUID();
      const queuedDraft: QueuedDraft = { id: `queued_${requestId}`, handingOff: true, content: text, images: files, options: sendOptions };
      const queuedRoute = { projectId: projectId ?? '', conversation: draftConversation };
      clearComposer();
      eraseDraft();
      if (latestOwner.current === composerOwner) setQueuedDrafts((q) => [...q, queuedDraft]);
      else updateQueue(queuedRoute, (q) => [...q, queuedDraft]);
      // A follow-up goes to the durable server queue, which sends it when
      // this session's turn ends even if this tab or device is gone by then.
      void (async () => {
        const stillQueued = () => !isComposerSealed() && !isComposerFrozen()
          && restoreQueue(queuedRoute).some(item => item.id === queuedDraft.id && !item.requiresReview);
        let outcome: 'accepted' | 'local' | 'review' = 'local';
        try {
          const uploadedImages = files.length > 0 ? await upload(files) : undefined;
          if (files.length > 0 && (!Array.isArray(uploadedImages) || uploadedImages.length !== files.length)) return;
          if (files.length && !stillQueued()) return;
          outcome = await queueFollowUpOnServer({ requestId, stillQueued, sessionId: conversation, model: gjcModel, effort: reasoningEffort, prompt: text, images: uploadedImages });
        } catch {
          outcome = 'review';
        } finally {
          if (!isComposerFrozen() && !isComposerSealed()) {
            updateQueue(queuedRoute, (q) => outcome === 'accepted'
              ? q.filter(item => item.id !== queuedDraft.id)
              : q.map(item => item.id === queuedDraft.id
                ? { ...item, handingOff: false, requiresReview: outcome === 'review' || item.requiresReview }
                : item));
            setQueuePulse((value) => value + 1);
          }
        }
      })();
      return;
    }
    if (disposition.kind === 'command' && /^\/handoff\b/.test(text.trim())) {
      useAppShellStore.getState().setPendingHandoff({ fromSessionId: conversation, projectId, at: Date.now() });
    }
    const owner = submissionOwner.current;
    if (!owner || submissionInFlight.current === owner) return;
    const finishOperation = beginComposerOperation('send');
    if (!finishOperation) return;
    submissionInFlight.current = owner;
    let dispatched = false;
    const isCurrent = () => submissionOwner.current === owner && latestOwner.current === composerOwner;
    const pauseQueued = () => {
      if (queued && isCurrent()) setQueuedDrafts(queue => queue.map(item => (queued.id ? item.id === queued.id : item === queued) ? { ...item, requiresReview: true } : item));
    };
    try {
      let images: unknown[];
      try { images = await upload(files, true); } catch (error) {
        if (!isCurrent()) return;
        const message = error instanceof Error ? error.message : 'Unknown error';
        addMessage({ type: 'error', content: `Failed to upload files: ${message}`, timestamp: new Date() });
        pauseQueued();
        return;
      }
      if (!isCurrent()) return;
      const summary = sessionLabel(selectedSession, text);
      let allocation: Awaited<ReturnType<typeof allocate>>;
      try { allocation = await allocate(summary, text, isCurrent); } catch (error) {
        if (!isCurrent()) return;
        const message = error instanceof Error ? error.message : 'Unknown error';
        addMessage({ type: 'error', content: `Failed to start a new session: ${message}`, timestamp: new Date() });
        pauseQueued();
        return;
      }
      if (!allocation || !isCurrent()) return;
      const { id, context } = allocation;
      if (queued) {
        const currentHead = restoreQueue({ projectId: projectId ?? '', conversation: draftConversation })[0];
        if (latestLoading.current || abortedTurn.current === conversation || !currentHead || (queued.id ? currentHead.id !== queued.id : currentHead !== queued) || currentHead.requiresReview || currentHead.pendingSteer) return;
      }
      // A new turn the user asked for reopens the queue that Stop closed.
      abortedTurn.current = null;
      if (sendMessage({ type: 'chat.send', sessionId: id, content: text, options: { ...sendOptions, images, goalUiVersion: 1 } }) === false) {
        addMessage({ type: 'error', content: 'Connection lost. Your draft has been kept; retry when connected.', timestamp: new Date() });
        // A refused socket write is known not to have dispatched. Leave the
        // queue intact; a real reconnect will wake the flush again.
        if (queued && (ws === undefined || ws?.readyState === WebSocket.OPEN)) pauseQueued();
        return;
      }
      dispatched = true;
      if (queued) setQueuedDrafts(queue => queue.filter((item, index) => queued.id ? item.id !== queued.id : index !== 0 || item !== queued));
      if (context) onSessionEstablished?.(id, context);
      addMessage({ type: 'user', sessionId: id, content: text, images: images as any, timestamp: new Date() });
      onSessionProcessing?.(id, { statusText: null, canInterrupt: true });
      setIsUserScrolledUp(false);
      setTimeout(() => { if (isCurrent()) scrollToBottom(); }, 100);
      // Typing during an upload belongs to the next draft, even in this session.
      if (!queued && storedInputRef.current === submittedDraft && inputRef.current === decodePastedTextDraft(submittedDraft).input && liveImages.current === files) { clearComposer(); eraseDraft(id); }
    } finally {
      if (submissionInFlight.current === owner) submissionInFlight.current = null;
      if (queued && isCurrent() && !dispatched) {
        queueInFlight.current = false;
        if (dispatchTimer.current) clearTimeout(dispatchTimer.current);
      }
      finishOperation();
    }
  }, [addMessage, allocate, applyAppCommand, attachedImages, clearComposer, composerOwner, conversation, draftConversation, draftPersistence.phase, draftReady, eraseDraft, gjcModel, isLoading, login, onLogout, onSessionEstablished, onSessionProcessing, optionsFor, projectId, reasoningEffort, resetCommandMenuState, restoreQueue, retryDraftPersistence, scrollToBottom, selectedProject, selectedSession, sendMessage, setIsUserScrolledUp, setQueuedDrafts, t, updateQueue, upload, ws]);
  useEffect(() => { submitRef.current = handleSubmit; }, [handleSubmit]);
  // The stopped turn has ended: the /retry typed while it was still stopping
  // runs now, exactly as it would have if it had been typed a second later.
  useEffect(() => {
    if (isLoading || !retryAfterStop.current) return;
    retryAfterStop.current = false;
    onRetryLastTurn?.();
  }, [isLoading, onRetryLastTurn]);
  useEffect(() => { retryAfterStop.current = false; }, [composerOwner]);

  const handleSteer = useCallback((event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>, queuedId?: string) => {
    event.preventDefault();
    const id = conversation;
    if (!draftReady || !isLoading || !selectedProject || !id) return;
    const route = { projectId: selectedProject.projectId, conversation: id };
    const queued = queuedId === undefined ? undefined : restoreQueue(route).find(item => item.id === queuedId);
    // Never promote a stale click, an unresolved handoff, or a recovered intent.
    if (queuedId !== undefined && (!queued || queued.handingOff || queued.pendingSteer || queued.requiresReview)) return;
    const text = queued?.content ?? fullPastedText({ ...decodePastedTextDraft(storedInputRef.current), input: inputRef.current });
    if (!text.trim() || (queued?.images ?? attachedImages).length || !isAutoSendable(classifyCommandInput(text))) return;
    const draft: QueuedDraft = { id: `steer_${randomUUID()}`, content: text, images: [], options: queued?.options ?? optionsFor(text), pendingSteer: true, steeredAt: Date.now() };
    const finishOperation = beginComposerOperation('steer', draft.id);
    if (!finishOperation) return;
    let sent: boolean | void;
    try { sent = sendMessage({ type: 'chat.steer', sessionId: id, content: text, requestId: draft.id }); } catch (error) { finishOperation(); throw error; }
    if (sent === false) {
      finishOperation();
      addMessage({ type: 'error', content: 'Connection lost. Your draft has been kept; retry when connected.', timestamp: new Date() });
      return;
    }
    // A missing reply does not mean rejection. Persist the unresolved claim so
    // neither a later turn nor a remount can send the same instruction again.
    const key = steerKey(id, text);
    const pending = steerWaiting.current.get(key) || [];
    pending.push({ draft, route });
    steerWaiting.current.set(key, pending);
    queueOwner.current = composerOwner;
    if (queued) {
      setQueuedDrafts((q) => q.map(item => item.id === queuedId ? draft : item));
    } else {
      setQueuedDrafts((q) => [...q, draft]);
      clearComposer();
      eraseDraft(id);
    }
  }, [addMessage, attachedImages, clearComposer, composerOwner, conversation, draftReady, eraseDraft, isLoading, optionsFor, restoreQueue, selectedProject, sendMessage, setQueuedDrafts]);
  const resolveSteerResult = useCallback((content: string, accepted: boolean, sessionId: string | null = conversation, requestId?: string, steeredAt?: string) => {
    if (!sessionId) return;
    const key = steerKey(sessionId, content);
    const list = steerWaiting.current.get(key);
    const route = { projectId: projectId ?? '', conversation: sessionId };
    // Current servers echo the durable draft ID. Only legacy replies without
    // an ID use FIFO-by-content; an unknown ID must never settle another draft.
    const matches = (draft: QueuedDraft) => draft.pendingSteer && draft.content === content
      && (requestId === undefined || draft.id === requestId);
    const index = list?.findIndex((item) => matches(item.draft)) ?? -1;
    const restored = sessionId === conversation ? restoreQueue(route).find(matches) : undefined;
    const pending = (index >= 0 ? list?.splice(index, 1)[0] : undefined) ?? (restored ? { draft: restored, route } : undefined);
    if (!pending) {
      const orphan = settleRetainedComposerSteer(sessionId, content, accepted, requestId);
      if (orphan?.id) finishComposerOperation(orphan.id);
      return;
    }
    if (!list?.length) steerWaiting.current.delete(key);
    const settle = (queue: QueuedDraft[]) => accepted
      ? queue.filter((item) => item.id !== pending.draft.id)
      : queue.map((item) => item.id === pending.draft.id ? { ...item, pendingSteer: false } : item);
    if (sessionId === conversation && pending.route.projectId === projectId) {
      setQueuedDrafts(settle);
      if (accepted) {
        // A recovered answer can arrive long after the message was persisted;
        // its own time is what lets the transcript row replace this echo.
        addMessage({ type: 'user', content: pending.draft.content, timestamp: steeredAt ? new Date(steeredAt) : new Date() });
        scrollToBottom();
      } else {
        addMessage({ type: 'system', isSystemNotice: true, noticeLevel: 'info',
          content: t('input.queue.steerFallback', { defaultValue: 'Could not steer the current turn. Your message was queued for the next turn.' }),
          timestamp: new Date() });
      }
    } else {
      updateQueue(pending.route, settle);
    }
    if (pending.draft.id) finishComposerOperation(pending.draft.id);
    // Acceptance confirms queue admission, not a new run. A late reply must
    // never mark an already completed conversation as processing again.
  }, [addMessage, conversation, projectId, restoreQueue, scrollToBottom, setQueuedDrafts, t, updateQueue]);

  useEffect(() => {
    if (!draftReady || !conversation || !chatMessages?.length || isComposerFrozen() || isComposerSealed()) return;
    const pending = queuedDrafts.filter((item) => item.pendingSteer);
    if (!pending.length) return;
    let lastUser: ChatMessage | undefined;
    for (let i = chatMessages.length - 1; i >= 0; i -= 1) {
      if (chatMessages[i]?.type === 'user') { lastUser = chatMessages[i]; break; }
    }
    const delivered = pending.filter((item) => {
      if (typeof item.steeredAt === 'number') {
        const minTime = item.steeredAt - 5_000;
        return chatMessages.some((message) => {
          if (message.type !== 'user') return false;
          const text = message.content ?? message.displayText;
          if (text !== item.content) return false;
          const time = message.timestamp instanceof Date ? message.timestamp.getTime()
            : typeof message.timestamp === 'number' ? message.timestamp
            : Date.parse(String(message.timestamp));
          return Number.isFinite(time) && time >= minTime;
        });
      }
      return !isLoading && lastUser !== undefined && (lastUser.content ?? lastUser.displayText) === item.content;
    });
    if (!delivered.length) return;
    const deliveredIds = new Set(delivered.map((item) => item.id).filter((id): id is string => Boolean(id)));
    const deliveredSet = new Set(delivered);
    for (const item of delivered) {
      const key = steerKey(conversation, item.content);
      const list = steerWaiting.current.get(key);
      if (list) {
        const remaining = list.filter((entry) => (item.id ? entry.draft.id !== item.id : entry.draft !== item));
        if (remaining.length) steerWaiting.current.set(key, remaining);
        else steerWaiting.current.delete(key);
      }
      if (item.id) finishComposerOperation(item.id);
    }
    setQueuedDrafts((queue) => queue.filter((item) => !(item.pendingSteer && (item.id ? deliveredIds.has(item.id) : deliveredSet.has(item)))));
  }, [chatMessages, conversation, draftReady, isLoading, queuedDrafts, setQueuedDrafts]);

  useEffect(() => {
    const switched = priorConversation.current !== composerOwner;
    priorConversation.current = composerOwner;
    queueOwner.current = composerOwner;
    const wasBusy = priorLoading.current;
    priorLoading.current = isLoading;
    if (isLoading || switched) { queueInFlight.current = false; if (dispatchTimer.current) clearTimeout(dispatchTimer.current); }
    const head = queuedDrafts[0];
    const verdict = decideQueueFlush({ sessionSwitched: switched, isLoading, wasLoading: wasBusy, queueLength: queuedDrafts.length, awaitingDispatchedTurn: queueInFlight.current, composerHasInput: Boolean(input.trim()) || pastedTextBlocks.length > 0 || attachedImages.length > 0, headAwaitingSteer: Boolean(head?.pendingSteer || head?.requiresReview || head?.handingOff), turnAborted: abortedTurn.current !== null && abortedTurn.current === conversation });
    // The first render after a route change must not inherit another run's
    // activity. Re-evaluate the actual route after the subscription grace.
    if (switched && head && !isLoading) {
      const timer = setTimeout(() => setQueuePulse(value => value + 1), 750);
      return () => clearTimeout(timer);
    }
    if (composerFrozen || !draftReady || draftPersistence.phase === 'error' || verdict.action !== 'flush' || !head || (ws !== undefined && ws?.readyState !== WebSocket.OPEN)) return;
    const timer = setTimeout(() => {
      if (isComposerFrozen() || latestOwner.current !== composerOwner || latestLoading.current || submissionInFlight.current || abortedTurn.current === conversation || (ws !== undefined && ws?.readyState !== WebSocket.OPEN)) return;
      // Only legacy text-only queues can be consumed by the offscreen sender.
      // Never hydrate a File-bearing intent from that lossy projection.
      const disk = conversation ? readQueuedMessages(conversation) : [];
      if (draftPersistence.phase === 'unavailable' && conversation && !head.images.length && disk.length < queuedDrafts.length) {
        setQueuedDrafts(disk.map((item) => ({ ...item, images: [] })));
        return;
      }
      const finishOperation = beginComposerOperation('queue-dispatch');
      if (!finishOperation) return;
      queueInFlight.current = true;
      if (dispatchTimer.current) clearTimeout(dispatchTimer.current);
      // Keep the queue head in durable storage until the actual socket send.
      // Never stage it in the input, where a tab switch or upload can lose it.
      void (async () => {
        try {
          await submitRef.current?.(syntheticSubmit(), head);
        } finally {
          finishOperation();
          if (latestOwner.current === composerOwner && queueInFlight.current) {
            dispatchTimer.current = setTimeout(() => { queueInFlight.current = false; setQueuePulse(n => n + 1); }, TURN_START_GRACE);
          }
        }
      })();
    }, verdict.delayMs);
    return () => clearTimeout(timer);
  }, [attachedImages.length, composerFrozen, composerOwner, conversation, draftPersistence.phase, draftReady, input, isLoading, pastedTextBlocks.length, queuePulse, queuedDrafts, setQueuedDrafts, socketPulse, ws]);
  useEffect(() => () => { queueOwner.current = ''; submitRef.current = null; if (dispatchTimer.current) clearTimeout(dispatchTimer.current); }, []);

  const syncInputOverlayScroll = useCallback((target: HTMLTextAreaElement) => { if (inputHighlightRef.current) { inputHighlightRef.current.scrollTop = target.scrollTop; inputHighlightRef.current.scrollLeft = target.scrollLeft; } }, []);
  const resize = useCallback((target: HTMLTextAreaElement) => {
    const previousText = resized.current;
    const previousHeight = target.style.height;
    const currentLineBreaks = (target.value.match(/\n/g) ?? []).length;
    const previousLineBreaks = previousText === null ? 0 : (previousText.match(/\n/g) ?? []).length;
    const mayShrink = previousText === null || target.value.length < previousText.length || currentLineBreaks < previousLineBreaks;
    let height: number;
    if (!mayShrink && target.scrollHeight > target.clientHeight) {
      // Growing or already clamped at max-height: never collapse to 'auto',
      // which triggers a reflow and scrollTop jump on mobile keyboards (Gboard).
      height = Math.max(22, target.scrollHeight);
      const nextHeight = `${height}px`;
      if (previousHeight !== nextHeight) target.style.height = nextHeight;
    } else if (!mayShrink && target.scrollHeight <= target.clientHeight) {
      // Text grew within the existing box height; leave height untouched.
      height = Math.max(22, target.clientHeight || target.scrollHeight);
    } else {
      const scrollTop = target.scrollTop;
      const scrollLeft = target.scrollLeft;
      // Measuring collapses the textarea for a moment. Hold the wrapper so the
      // transcript above is not resized (and its scroll clamped) meanwhile.
      const wrapper = target.parentElement;
      const heldMinHeight = wrapper?.style.minHeight ?? '';
      if (wrapper) wrapper.style.minHeight = `${wrapper.offsetHeight}px`;
      target.style.height = 'auto';
      height = Math.max(22, target.scrollHeight);
      const nextHeight = `${height}px`;
      if (previousHeight !== nextHeight) target.style.height = nextHeight;
      else target.style.height = previousHeight;
      if (wrapper) wrapper.style.minHeight = heldMinHeight;
      if (target.scrollTop !== scrollTop) target.scrollTop = scrollTop;
      if (target.scrollLeft !== scrollLeft) target.scrollLeft = scrollLeft;
    }
    if (!lineHeight.current) { const parsed = parseInt(window.getComputedStyle(target).lineHeight); lineHeight.current = Number.isFinite(parsed) ? parsed : 24; }
    setExpanded(height > lineHeight.current * 2);
    resized.current = target.value;
    syncInputOverlayScroll(target);
  }, [syncInputOverlayScroll]);
  useLayoutEffect(() => { if (textareaRef.current && resized.current !== input) resize(textareaRef.current); }, [input, resize]);
  const describeRejections = useCallback((rejected: ComposerAttachmentRejection[]) => {
    const named = (reason: ComposerAttachmentRejection['reason']) => rejected.filter((item) => item.reason === reason).map((item) => item.name);
    const parts: string[] = [];
    const tooLarge = named('too-large');
    if (tooLarge.length) parts.push(t('input.attachment.tooLarge', { names: tooLarge.join(', '), defaultValue: '{{names}} is larger than 500 MB.' }));
    const empty = named('empty');
    if (empty.length) parts.push(t('input.attachment.empty', { names: empty.join(', '), defaultValue: '{{names}} is empty.' }));
    const tooMany = named('too-many');
    if (tooMany.length) parts.push(t('input.attachment.tooMany', { count: MAX_COMPOSER_IMAGES, names: tooMany.join(', '), defaultValue: 'At most {{count}} files can be attached, so {{names}} was not added.' }));
    return parts.join(' ') || null;
  }, [t]);
  const handleImageFiles = useCallback((files: readonly unknown[]) => {
    if (isComposerSealed()) return;
    const { accepted, rejected } = partitionComposerAttachments(files, MAX_COMPOSER_IMAGES - liveImages.current.length);
    if (accepted.length) setAttachedImages((old) => [...old, ...accepted].slice(0, MAX_COMPOSER_IMAGES));
    setAttachmentNotice(describeRejections(rejected));
  }, [describeRejections, setAttachedImages]);
  const attachmentError = (error: Error) => { setAttachmentNotice(error.message); };
  const getFilesFromEvent = async (event: DropEvent) => {
    if (isComposerSealed()) return [];
    if (!Array.isArray(event) && event.type !== 'drop' && event.type !== 'change') return composerFilesFromEvent(event);
    // Dropped/pasted input revokes a freeze rather than discarding the Files.
    invalidateComposerFreeze();
    const finish = beginComposerOperation('attachment');
    if (!finish) return [];
    try {
      const files = (await composerFilesFromEvent(event)).filter((file): file is File => file instanceof File);
      handleImageFiles(files);
      return files;
    } finally { finish(); }
  };
  const { getRootProps, getInputProps, isDragActive } = useDropzone({ maxSize: MAX_COMPOSER_IMAGE_BYTES, maxFiles: MAX_COMPOSER_IMAGES, getFilesFromEvent, onError: attachmentError, noClick: true, noKeyboard: true });
  const open = () => chooseComposerAttachments(handleImageFiles, attachmentError);
  const handleInputChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { if (isComposerSealed()) { event.preventDefault?.(); event.target.value = inputRef.current; return; } const value = event.target.value; const position = event.target.selectionStart; if (voiceInsertion.active) voiceInsertion.anchor(value, position, event.target.selectionEnd, true); setVoicePaint(null); setInput(value); inputRef.current = value; setCursorPosition(position); if (!value.trim()) { event.target.style.height = 'auto'; setExpanded(false); resetCommandMenuState(); } else handleCommandInputChange(value, position); }, [handleCommandInputChange, resetCommandMenuState, setCursorPosition, setInput, voiceInsertion]);
  // Only clipboard entries that really are files reach the attachment path: a
  // text entry yields null here, so pasted text is never reported as a refused
  // attachment. A pasted non-image file is refused out loud like any other.
  const handlePaste = useCallback((event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (isComposerSealed()) { event.preventDefault?.(); return; }
    const items = Array.from(event.clipboardData.items);
    const pasted = items.map((item) => item.getAsFile?.()).filter((file): file is File => file instanceof File);
    const files = items.length ? pasted : Array.from(event.clipboardData.files);
    if (files.length) handleImageFiles(files);
    // Some clipboard providers expose files or restricted text entries but
    // throw when synchronous text access is attempted. Keep normal browser
    // paste and the attachment flow working when that happens.
    let text = '';
    try { text = event.clipboardData.getData?.('text/plain') ?? ''; } catch { return; }
    if (text.trim() && shouldCollapsePaste(text)) {
      event.preventDefault();
      updatePastedDraft((draft) => ({ ...draft, blocks: [...draft.blocks, { id: randomUUID(), text }] }));
    }
  }, [handleImageFiles, updatePastedDraft]);
  const handleTextareaInput = useCallback((event: FormEvent<HTMLTextAreaElement>) => { if (isComposerSealed()) { event.preventDefault?.(); event.currentTarget.value = inputRef.current; return; } resize(event.currentTarget); setCursorPosition(event.currentTarget.selectionStart); syncInputOverlayScroll(event.currentTarget); }, [resize, setCursorPosition, syncInputOverlayScroll]);
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>, beforeSubmit?: () => boolean) => {
    if (isComposerSealed()) { event.preventDefault(); return; }
    if (handleMoveSuggestionsKeyDown(event) || handleCommandMenuKeyDown(event) || handleFileMentionsKeyDown(event) || event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    // A phone keyboard's Enter is the newline key. Sending only through the
    // visible Send button keeps a long, multi-line message from leaving by
    // accident; Ctrl/Cmd+Enter still sends for an external keyboard.
    if (isTouchOrMobileDevice() && !event.ctrlKey && !event.metaKey) return;
    // Enter and Shift+Enter continue a numbered list; Ctrl/Cmd+Enter still sends.
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      const target = event.currentTarget;
      const edit = orderedListContinuation(target.value, target.selectionStart, target.selectionEnd);
      if (edit) {
        event.preventDefault();
        target.setRangeText(edit.text, edit.start, edit.end, 'end');
        const next = target.value;
        const position = target.selectionStart;
        setInput(next);
        inputRef.current = next;
        setCursorPosition(position);
        handleCommandInputChange(next, position);
        resize(target);
        syncInputOverlayScroll(target);
        return;
      }
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey || (!event.shiftKey && !event.ctrlKey && !event.metaKey && !sendByCtrlEnter)) {
      event.preventDefault();
      if (!beforeSubmit?.()) void handleSubmit(event);
    }
  }, [handleCommandInputChange, handleCommandMenuKeyDown, handleFileMentionsKeyDown, handleMoveSuggestionsKeyDown, handleSubmit, resize, sendByCtrlEnter, setCursorPosition, setInput, syncInputOverlayScroll]);
  const handleVoiceStart = useCallback(() => {
    voiceInsertion.committed = '';
    voiceInsertion.transcript = '';
    voiceInsertion.anchor(inputRef.current, textareaRef.current?.selectionStart, textareaRef.current?.selectionEnd);
    setVoicePaint(null);
  }, [voiceInsertion]);
  const applyVoiceText = useCallback((text: string) => {
    if (isComposerSealed()) return;
    const visible = queueOwner.current === composerOwner;
    const next = voiceInsertion.insert(visible ? inputRef.current : voiceInsertion.value, text);
    setInput(next.value);
    if (visible) {
      inputRef.current = next.value;
      voiceCaret.current = { owner: composerOwner, value: next.value, position: next.range.end };
      setVoicePaint({ owner: composerOwner, range: next.range });
    }
  }, [composerOwner, setInput, voiceInsertion]);
  const handleVoicePartial = applyVoiceText;
  const handleVoicePartialReset = useCallback(() => {
    const visible = queueOwner.current === composerOwner;
    const restored = voiceInsertion.reset(visible ? inputRef.current : voiceInsertion.value);
    setInput(restored);
    if (visible) { inputRef.current = restored; setVoicePaint(null); }
  }, [composerOwner, setInput, voiceInsertion]);
  const handleVoiceTranscript = useCallback((text: string, send?: boolean) => {
    if (isComposerSealed()) return;
    const isCurrent = queueOwner.current === composerOwner && submissionOwner.current !== null;
    const shouldSend = send && isCurrent && !isComposerFrozen();
    applyVoiceText(text);
    voiceInsertion.active = false;
    if (shouldSend) void submitRef.current?.(syntheticSubmit());
  }, [applyVoiceText, composerOwner, voiceInsertion]);
  const handleTextareaClick = useCallback((event: MouseEvent<HTMLTextAreaElement>) => {
    const element = event.currentTarget;
    setCursorPosition(element.selectionStart);
    if (voiceInsertion.active) voiceInsertion.anchor(inputRef.current, element.selectionStart, element.selectionEnd, true);
  }, [setCursorPosition, voiceInsertion]);
  const editQueuedDraft = useCallback((index: number) => {
    if (!draftReady || isComposerSealed()) return;
    const item = queuedDrafts[index];
    if (!item) return;
    // Keep an unrelated active draft instead of replacing it during queue edit.
    const currentText = fullPastedText({ ...decodePastedTextDraft(storedInputRef.current), input: inputRef.current });
    setQueuedDrafts((q) => [...q.filter((_, position) => position !== index), ...(currentText || attachedImages.length ? [{ id: newQueuedDraftId(), content: currentText, images: attachedImages, requiresReview: true }] : [])]);
    replaceInput(item.content); inputRef.current = item.content; setAttachedImages(item.images); textareaRef.current?.focus();
  }, [attachedImages, draftReady, queuedDrafts, setAttachedImages, replaceInput, setQueuedDrafts]);
  const editServerQueuedMessage = useCallback(async (item: { id: string; prompt: string; images?: Array<{ name?: string; path: string; size?: number; mimeType?: string }> }) => {
    if (!draftReady || isComposerSealed()) return;
    const currentText = fullPastedText({ ...decodePastedTextDraft(storedInputRef.current), input: inputRef.current });
    if (currentText || attachedImages.length) {
      setQueuedDrafts((q) => [...q, { id: newQueuedDraftId(), content: currentText, images: attachedImages, requiresReview: true }]);
    }
    replaceInput(item.prompt);
    inputRef.current = item.prompt;
    if (item.images?.length) {
      const restored = await Promise.all(item.images.map(async (attachment) => {
        const filename = attachment.path.split(/[\\/]/).pop() || '';
        if (!filename) return null;
        try {
          const response = await authenticatedFetch(`/api/assets/images/${encodeURIComponent(filename)}`);
          if (!response.ok) return null;
          const blob = await response.blob();
          return new File([blob], attachment.name || filename, { type: attachment.mimeType || blob.type || 'application/octet-stream' });
        } catch {
          return null;
        }
      }));
      setAttachedImages(restored.filter((file): file is File => file !== null));
    } else {
      setAttachedImages([]);
    }
    textareaRef.current?.focus();
  }, [attachedImages, draftReady, replaceInput, setAttachedImages, setQueuedDrafts]);
  const deleteQueuedDraft = useCallback((index: number) => { if (draftReady && !isComposerSealed()) setQueuedDrafts((q) => q.filter((_, position) => position !== index)); }, [draftReady, setQueuedDrafts]);
  const moveQueuedDraft = useCallback((from: number, to: number) => { if (draftReady && !isComposerSealed()) setQueuedDrafts((q) => reorderQueue(q, from, to)); }, [draftReady, setQueuedDrafts]);
  const handleClearInput = useCallback(() => { clearComposer(); textareaRef.current?.focus(); }, [clearComposer]);
  // The Changes tab's line comments arrive here: one new paragraph with the
  // reference and the quote, focus moved to the composer, ready to send.
  const insertAtEnd = useCallback((text: string) => { if (isComposerSealed() || !text.trim()) return; const next = inputRef.current.trim() ? `${inputRef.current.trimEnd()}\n\n${text}` : text; setInput(next); inputRef.current = next; textareaRef.current?.focus(); }, [setInput]);
  // Stop ends the turn without ending the user's intent to stop: the queued
  // drafts stay, but nothing sends them until the user starts a turn again.
  const handleAbortSession = useCallback(() => { if (isComposerSealed() || !canAbortSession) return; const id = selectedSession?.id || currentSessionId; if (!id) { console.warn('Abort requested but no session ID is available.'); return; } abortedTurn.current = id; sendMessage({ type: 'chat.abort', sessionId: id }); }, [canAbortSession, currentSessionId, selectedSession?.id, sendMessage]);
  const handlePermissionDecision = useCallback((requestIds: string | string[], decision: PermissionDecision) => {
    const finishOperation = beginComposerOperation('send');
    if (!finishOperation) return;
    try {
      const ids = (Array.isArray(requestIds) ? requestIds : [requestIds]).filter(Boolean);
      const sent = ids.filter((requestId) => sendMessage(permissionResponseMessage(requestId, decision)) !== false);
      if (sent.length) setPendingPermissionRequests((requests) => requests.filter((request) => !sent.includes(request.requestId)));
    } finally { finishOperation(); }
  }, [sendMessage, setPendingPermissionRequests]);
  // A scheduled message runs in a stored session, and a chat with no history
  // has none yet. The schedule control asks for one here, through the same
  // allocation a first send uses, so the message can be the first turn.
  const ensureSessionForSchedule = useCallback(async (prompt: string): Promise<string | null> => {
    if (isComposerSealed() || isComposerFrozen() || !draftReady || !selectedProject) return null;
    if (conversation) return conversation;
    // A chat-mode workspace has no persistent coding session to schedule into.
    if (isChatProject(selectedProject)) return null;
    const owner = submissionOwner.current;
    const isCurrent = () => submissionOwner.current === owner && latestOwner.current === composerOwner;
    try {
      const allocation = await allocate(sessionLabel(selectedSession, prompt), prompt, isCurrent);
      if (!allocation || !isCurrent()) return null;
      if (allocation.context) onSessionEstablished?.(allocation.id, allocation.context);
      return allocation.id;
    } catch {
      return null;
    }
  }, [allocate, composerOwner, conversation, draftReady, onSessionEstablished, selectedProject, selectedSession]);
  const handleInputFocusChange = useCallback((focused: boolean) => { setFocused(focused); onInputFocusChange?.(focused); }, [onInputFocusChange]);
  return { useWorktree, setUseWorktree, composerFrozen, draftPersistence, draftReady, retryDraftPersistence, input, setInput, pastedTextBlocks, updatePastedText, removePastedText, textareaRef, inputHighlightRef, isTextareaExpanded, slashCommands, slashCommandsCount, skillCommands: slashCommands.filter((command) => command.type === 'skill'), filteredCommands, frequentCommands, commandQuery, showCommandMenu, selectedCommandIndex, resetCommandMenuState, handleCommandSelect, handleToggleCommandMenu, showFileDropdown, fileMentionStatus, filteredFiles: filteredFiles as MentionableFile[], selectedFileIndex, renderInputWithMentions, selectFile, showMoveDropdown, moveSuggestions, selectedMoveIndex, selectMoveFolder, attachedImages, setAttachedImages, attachmentUploadProgress, attachmentNotice, dismissAttachmentNotice: () => setAttachmentNotice(null), getRootProps, getInputProps, isDragActive, openImagePicker: open, handleSubmit, handleSteer, modelPickerTrigger, queuedDrafts, editQueuedDraft, editServerQueuedMessage, deleteQueuedDraft, moveQueuedDraft, resolveSteerResult, handleVoiceTranscript, handleVoicePartial, handleVoicePartialReset, handleVoiceStart, voiceRange, insertAtEnd, handleInputChange, handleKeyDown, handlePaste, handleTextareaClick, handleTextareaInput, syncInputOverlayScroll, handleClearInput, handleAbortSession, handlePermissionDecision, handleInputFocusChange, isInputFocused, commandModalPayload, closeCommandModal: () => setModal(null), showCostModal, ensureSessionForSchedule, isWorkspace: workspaceTarget.isWorkspace, workspaceCandidates: workspaceTarget.candidates, workspaceTargetValue: workspaceTarget.target, pickWorkspaceTarget: workspaceTarget.pickTarget };
}
