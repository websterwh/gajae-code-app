import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  RefObject,
  ReactNode,
  TouchEvent,
} from 'react';
import type { DropzoneInputProps, DropzoneRootProps } from 'react-dropzone';
import { PlusIcon, Loader2, ArrowUpIcon, ForwardIcon, AlertTriangleIcon, XIcon, Maximize2Icon, Minimize2Icon } from 'lucide-react';

import type { VoiceRange } from '../utils/voiceDraft';
import { classifyCommandInput, isAutoSendable } from '../commandDispatchPolicy';
import { isComposerSealed, registerComposerInputValue, subscribeComposerFreeze } from '../../../shared/composerFreeze';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { useVoiceAvailable } from '../hooks/useVoiceAvailable';
import { fullPastedText, type PastedTextBlock } from '../utils/pastedTextDraft';
import type { QueuedDraft } from '../hooks/useChatComposerState';
import type { DraftPersistenceStatus } from '../hooks/useDurableComposerDraft';
import type { WorkspaceCandidate } from '../hooks/useWorkspaceTarget';
import type { PendingPermissionRequest, PermissionDecision } from '../types/types';
import type { ProviderModelOption } from '../../../types/app';
import type { PermissionModeUpdate, ProjectPermissions } from '../../../hooks/useProjectPermissions';
import { useUiPreferences } from '../../../hooks/useUiPreferences';
import { showErrorToast } from '../../../stores/useToastStore';
import {
  PromptInput,
  PromptInputHeader,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
  PromptInputSubmit,
  Tooltip,
  Button,
} from '../../../shared/view/ui';

import { VoiceDraftText } from './VoiceDraftText';
import { ChatLink, githubRepository, LinkedText, textLinks } from './LinkedText';
import CommandMenu from './CommandMenu';
import { CommandText } from './CommandText';
import ImageAttachment from './ImageAttachment';
import VoiceInputButton from './VoiceInputButton';
import PermissionRequestsBanner from './PermissionRequestsBanner';
import QueuedMessageCard from './QueuedMessageCard';
import AgentConfigurationPicker from './AgentConfigurationPicker';
import ModelAndReasoningPicker from './ModelAndReasoningPicker';
import PermissionModePicker from './PermissionModePicker';
import ContextUsageRing from './ContextUsageRing';
import type { ReasoningEffort } from './reasoningEffort';
import SkillPicker from './SkillPicker';
import WorkspaceTargetChip from './WorkspaceTargetChip';
import ScheduleSendControl from './ScheduleSendControl';
import ScheduledMessageQueue, { type ScheduledAttachment } from './ScheduledMessageQueue';

interface MentionableFile {
  name: string;
  path: string;
}

interface SlashCommand {
  name: string;
  description?: string;
  namespace?: string;
  path?: string;
  type?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ChatComposerProps {
  /** Provider-specific capabilities; omitted controls retain native behavior. */
  capabilities?: { attachments?: boolean; agentSetup?: boolean; skills?: boolean; queue?: boolean; context?: boolean };
  modelControl?: ReactNode;
  extraTools?: ReactNode;
  /** Page freeze is reversible; typing revokes its receipt instead of losing input. */
  composerFrozen?: boolean;
  scheduleSessionId?: string;
  /** Starts a session for a schedule when the chat has no history yet. */
  onScheduleSessionNeeded?: (prompt: string) => Promise<string | null>;
  onScheduleSent?: (prompt: string) => void;
  chatMode?: boolean;
  voiceOwnerKey?: string;
  onVoiceStart?: () => void;
  voiceRange?: VoiceRange;
  draftPersistence?: DraftPersistenceStatus;
  onRetryDraftPersistence?: () => Promise<boolean>;
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (requestIds: string | string[], decision: PermissionDecision) => void;
  /** A run is in flight for the viewed session: the primary button is Stop, Enter queues. */
  isLoading: boolean;
  onAbortSession: () => void;
  sessionState: Record<string, unknown> | null;
  onShowTokenUsage: () => void;
  onSubmit: (
    event: FormEvent<HTMLFormElement>
      | MouseEvent<HTMLButtonElement>
      | TouchEvent<HTMLButtonElement>
      | KeyboardEvent<HTMLTextAreaElement>,
  ) => void;
  onSteer: (event: MouseEvent<HTMLButtonElement>, queuedId?: string) => void;
  isDragActive: boolean;
  /** Model pinned to this session, if any; outranks the last-run model. */
  sessionPinnedModel?: string | null;
  /** The run-location control, rendered first among the composer tools. */
  sessionLocationControl?: ReactNode;
  queuedDrafts: QueuedDraft[];
  autoCompacting?: boolean;
  onEditQueuedDraft: (index: number) => void;
  onEditServerQueuedMessage?: (item: { id: string; prompt: string; images?: ScheduledAttachment[] }) => void | Promise<void>;
  onDeleteQueuedDraft: (index: number) => void;
  onMoveQueuedDraft: (from: number, to: number) => void;
  pastedTextBlocks?: PastedTextBlock[];
  onUpdatePastedText?: (id: string, text: string) => void;
  onRemovePastedText?: (id: string) => void;
  attachedImages: File[];
  attachmentUploadProgress?: ReadonlyMap<File, number> | null;
  onRemoveImage: (index: number) => void;
  attachmentNotice: string | null;
  onDismissAttachmentNotice: () => void;
  showFileDropdown: boolean;
  fileMentionStatus?: string;
  filteredFiles: MentionableFile[];
  /** `/move` is being typed and the server offered folders for its argument. */
  showMoveDropdown?: boolean;
  moveSuggestions?: MentionableFile[];
  selectedMoveIndex?: number;
  onSelectMoveFolder?: (folder: MentionableFile) => void;
  selectedFileIndex: number;
  onSelectFile: (file: MentionableFile) => void;
  recognizedCommands?: readonly { name: string }[];
  filteredCommands: SlashCommand[];
  skillCommands: SlashCommand[];
  selectedCommandIndex: number;
  onCommandSelect: (command: SlashCommand, index: number, isHover: boolean) => void;
  onCloseCommandMenu: () => void;
  isCommandMenuOpen: boolean;
  frequentCommands: SlashCommand[];
  getRootProps: <T extends DropzoneRootProps>(props?: T) => T;
  getInputProps: <T extends DropzoneInputProps>(props?: T) => T;
  openImagePicker: () => void;
  inputHighlightRef: RefObject<HTMLDivElement | null>;
  renderInputWithMentions: (text: string) => ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  input: string;
  onVoiceTranscript?: (text: string, send?: boolean) => void;
  onVoicePartial?: (text: string) => void;
  onVoiceReset?: () => void;
  onInputChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onTextareaClick: (event: MouseEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>, beforeSubmit?: () => boolean) => void;
  onTextareaPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onTextareaScrollSync: (target: HTMLTextAreaElement) => void;
  onTextareaInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  onInputFocusChange?: (focused: boolean) => void;
  placeholder: string;
  isTextareaExpanded: boolean;
  sendByCtrlEnter?: boolean;
  modelPreset?: string;
  modelPresetOptions?: ProviderModelOption[];
  modelOptions?: ProviderModelOption[];
  acpAgents?: { id: string; name: string }[];
  onSelectAcpAgent?: (agentId: string) => Promise<unknown> | unknown;
  /** Whether `modelOptions` is the runtime's answer; see ModelAndReasoningPicker. */
  availabilityKnown?: boolean;
  modelPresetsLoading?: boolean;
  /** Monotonic signal: each increment opens the model preset popup. */
  modelPickerOpenTrigger?: number;
  onSelectModelPreset?: (value: string) => Promise<unknown> | unknown;
  reasoningEffort?: ReasoningEffort;
  onSelectReasoningEffort?: (value: ReasoningEffort) => void;
  /** The selected project's permission policy; null reserves its toolbar slot. */
  permissions?: ProjectPermissions | null;
  onSelectPermissionMode?: (update: PermissionModeUpdate) => Promise<unknown> | unknown;
  permissionsBusy?: boolean;
  /** True when the selected project is a workspace root; shows the target chip. */
  isWorkspace?: boolean;
  workspaceRootName?: string;
  workspaceCandidates?: WorkspaceCandidate[];
  workspaceTarget?: WorkspaceCandidate | null;
  onPickWorkspaceTarget?: (candidate: WorkspaceCandidate | null) => void;
}

export default function ChatComposer({
  scheduleSessionId,
  onScheduleSessionNeeded,
  onScheduleSent,
  composerFrozen = false,
  chatMode = false,
  voiceOwnerKey,
  onVoiceStart,
  voiceRange,
  draftPersistence,
  onRetryDraftPersistence,
  pendingPermissionRequests,
  handlePermissionDecision,
  isLoading,
  onAbortSession,
  sessionState,
  onShowTokenUsage,
  onSubmit,
  onSteer,
  isDragActive,
  sessionPinnedModel,
  sessionLocationControl,
  queuedDrafts,
  autoCompacting = false,
  onEditQueuedDraft,
  onEditServerQueuedMessage,
  onDeleteQueuedDraft,
  onMoveQueuedDraft,
  pastedTextBlocks = [],
  onUpdatePastedText,
  onRemovePastedText,
  attachedImages,
  attachmentUploadProgress,
  onRemoveImage,
  attachmentNotice,
  onDismissAttachmentNotice,
  showFileDropdown,
  fileMentionStatus = 'ready',
  filteredFiles,
  showMoveDropdown = false,
  moveSuggestions = [],
  selectedMoveIndex = -1,
  onSelectMoveFolder,
  selectedFileIndex,
  onSelectFile,
  recognizedCommands,
  filteredCommands,
  skillCommands,
  selectedCommandIndex,
  onCommandSelect,
  onCloseCommandMenu,
  isCommandMenuOpen,
  frequentCommands,
  getRootProps,
  getInputProps,
  openImagePicker,
  inputHighlightRef,
  renderInputWithMentions,
  textareaRef,
  input,
  onVoiceTranscript,
  onVoicePartial,
  onVoiceReset,
  onInputChange,
  onTextareaClick,
  onTextareaKeyDown,
  onTextareaPaste,
  onTextareaScrollSync,
  onTextareaInput,
  onInputFocusChange,
  placeholder,
  isTextareaExpanded,
  sendByCtrlEnter,
  modelPreset = 'default',
  modelPresetOptions = [],
  modelOptions = [],
  acpAgents,
  onSelectAcpAgent,
  availabilityKnown = false,
  modelPresetsLoading,
  modelPickerOpenTrigger,
  onSelectModelPreset = () => {},
  reasoningEffort = 'default',
  onSelectReasoningEffort = () => {},
  permissions = null,
  onSelectPermissionMode = () => {},
  permissionsBusy = false,
  isWorkspace = false,
  workspaceRootName = '',
  workspaceCandidates = [],
  workspaceTarget = null,
  onPickWorkspaceTarget = () => {},
  capabilities = {}, modelControl, extraTools,
}: ChatComposerProps) {
  const { t } = useTranslation('chat');
  const sealed = useSyncExternalStore(subscribeComposerFreeze, isComposerSealed, () => false);
  const [editorExpanded, setEditorExpanded] = useState(false);
  const hasDraftText = Boolean(input.trim()) || pastedTextBlocks.some((block) => Boolean(block.text.trim()));
  const largeEditor = editorExpanded && hasDraftText;
  const showEditorToggle = largeEditor || (isTextareaExpanded && hasDraftText);
  useEffect(() => { if (!hasDraftText) setEditorExpanded(false); }, [hasDraftText]);
  const toggleEditorSize = () => {
    setEditorExpanded(!largeEditor);
    textareaRef.current?.focus({ preventScroll: true });
  };
  const attachInput = (inputElement: HTMLTextAreaElement | null) => {
    textareaRef.current = inputElement;
    if (!inputElement) return;
    const unregister = registerComposerInputValue(inputElement, () => input);
    return () => { unregister(); if (textareaRef.current === inputElement) textareaRef.current = null; };
  };
  const commandMenuPosition = useMemo(() => {
    if (!isCommandMenuOpen) {
      return { top: 0, left: 16, bottom: 90 };
    }
    const textareaRect = textareaRef.current?.getBoundingClientRect();
    return {
      top: textareaRect ? Math.max(16, textareaRect.top - 316) : 0,
      left: textareaRect ? textareaRect.left : 16,
      bottom: textareaRect ? window.innerHeight - textareaRect.top + 8 : 90,
    };
  }, [isCommandMenuOpen, textareaRef]);

  // Voice state is hosted here (not in the mic button) so the main Send button can stop
  // recording and send the transcript in one tap, the way the mic button drops it in the box.
  const voiceAvailable = useVoiceAvailable();
  const { preferences: { voiceStreaming } } = useUiPreferences();
  // Use the root toast layer instead of a pop-up clipped by the composer.
  const handleVoiceError = showErrorToast;
  const noopTranscript = useCallback(() => {}, []);
  const { state: voiceState, level: voiceLevel, toggle: voiceToggle, stop: voiceStop } = useVoiceInput(
    onVoiceTranscript ?? noopTranscript,
    handleVoiceError,
    voiceOwnerKey,
    { streaming: voiceStreaming, onStart: onVoiceStart, onPartial: onVoicePartial, onStreamReset: onVoiceReset },
  );
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      const primary = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && (event.code === 'KeyD' || event.key.toLowerCase() === 'd');
      const alternate = event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'v';
      if ((!primary && !alternate) || event.isComposing || event.defaultPrevented || !voiceAvailable || sealed) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || (voiceState !== 'idle' && voiceState !== 'recording')) return;
      voiceToggle();
    };
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
  }, [sealed, voiceAvailable, voiceState, voiceToggle]);
  const isRecording = voiceState === 'recording';
  const isVoiceBusy = voiceState !== 'idle' && !isRecording;

  // Detect if the question panel is active
  const hasQuestionPanel = pendingPermissionRequests.some((r) => r.toolName === 'ask');

  const finishVoiceBeforeSubmit = () => {
    if (voiceState === 'idle') return false;
    // Finalize through the same path as the recording Send button. Its final
    // transcript callback submits once, after microphone capture has stopped.
    if (isRecording) voiceStop({ send: true });
    return true;
  };
  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (finishVoiceBeforeSubmit()) event.preventDefault();
    else onSubmit(event);
  };

  // What the NEXT turn will run: a session's pinned model outranks the model
  // it last ran with, because the backend resolves the pin when dispatching.
  const reportedModel = typeof sessionState?.modelId === 'string' && sessionState.modelId.trim()
    ? sessionState.modelId.trim()
    : undefined;
  const displayedModel = sessionPinnedModel?.trim() || reportedModel;

  const schedulePrompt = fullPastedText({ input, blocks: pastedTextBlocks });
  const disposition = classifyCommandInput(schedulePrompt);
  const canSubmitSideQuestion = isLoading && disposition.kind === 'app-action' && disposition.command.actionId === 'open-side-chat';
  const canSubmitCommand = isLoading && disposition.kind !== 'allow' && !canSubmitSideQuestion;
  const showSteer = capabilities.queue !== false && isLoading;
  const canQueueDraft = showSteer && hasDraftText && disposition.kind === 'allow';
  const canSteer = canQueueDraft && !composerFrozen && attachedImages.length === 0;
  const submitHint = sendByCtrlEnter
    ? t('input.hintText.ctrlEnter')
    : t('input.hintText.enter');
  // While a run is in flight the primary button is Stop, as in Codex and
  // Cursor: there is no status strip above the composer, the run's progress
  // lives in the transcript, and Escape does the same thing as this button.
  // A typed draft does not take the button back: Enter queues it, and the
  // arrow beside Stop does the same for a click.
  const [scheduleRevision, setScheduleRevision] = useState(0);
  const stopLabel = `${t('input.stop')} · Esc`;
  const queueDraft = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!finishVoiceBeforeSubmit()) onSubmit(event);
  };

  return (
    <div data-composer-root="" className="chat-composer-shell relative shrink-0 px-2 pt-0 pb-2 sm:px-4 sm:pb-4 md:px-4 md:pb-6">
      {pendingPermissionRequests.length > 0 && (
        <div className="mx-auto mb-3 max-w-chat">
          <PermissionRequestsBanner
            pendingPermissionRequests={pendingPermissionRequests}
            handlePermissionDecision={handlePermissionDecision}
          />
        </div>
      )}

      {queuedDrafts.map((draft, index) => (
        <QueuedMessageCard
          key={`${index}:${draft.content}`}
          content={draft.content}
          imageCount={draft.images.length}
          pendingSteer={draft.pendingSteer}
          waitingForCompaction={autoCompacting && draft.pendingSteer === true}
          requiresReview={draft.requiresReview}
          position={index + 1}
          total={queuedDrafts.length}
          onSteer={showSteer && !composerFrozen && draft.id && !draft.handingOff && !draft.pendingSteer
            && !draft.requiresReview && !draft.images.length && draft.content.trim() && isAutoSendable(classifyCommandInput(draft.content))
            ? (event) => onSteer(event, draft.id) : undefined}
          onEdit={() => onEditQueuedDraft(index)}
          onDelete={() => onDeleteQueuedDraft(index)}
          onMoveUp={index > 0 ? () => onMoveQueuedDraft(index, index - 1) : undefined}
          onMoveDown={index < queuedDrafts.length - 1 ? () => onMoveQueuedDraft(index, index + 1) : undefined}
        />
      ))}

      {scheduleSessionId && (
        <ScheduledMessageQueue
          key={scheduleSessionId}
          sessionId={scheduleSessionId}
          refreshKey={scheduleRevision}
          isLoading={isLoading}
          onEditQueuedMessage={onEditServerQueuedMessage}
        />
      )}

      {draftPersistence?.phase === 'error' && onRetryDraftPersistence && (
        <div role="alert" className="mx-auto mb-2 flex max-w-chat items-center justify-between gap-2 rounded-md border border-destructive/30 p-2 text-xs text-destructive">
          <span>{t('input.draftPersistence.failed', { defaultValue: 'Draft saving failed. Keep this window open.' })} ({draftPersistence.reason})</span>
          <Button type="button" size="sm" variant="outline" onClick={() => { void onRetryDraftPersistence(); }}>
            {t('input.draftPersistence.retry', { defaultValue: 'Retry draft saving' })}
          </Button>
        </div>
      )}

      {isWorkspace && (
        <WorkspaceTargetChip
          workspaceRootName={workspaceRootName}
          candidates={workspaceCandidates}
          target={workspaceTarget}
          onPick={onPickWorkspaceTarget}
        />
      )}

      {!hasQuestionPanel && <div className="relative mx-auto max-w-chat">
        {showMoveDropdown && onSelectMoveFolder && moveSuggestions.length > 0 && (
          <div className="absolute right-0 bottom-full left-0 z-50 mb-2 max-h-48 overflow-y-auto rounded-xl border border-border/50 bg-card/95 shadow-lg backdrop-blur-md">
            {moveSuggestions.map((folder, index) => (
              <div
                key={folder.path}
                className={`cursor-pointer touch-manipulation border-b border-border/30 px-4 py-3 last:border-b-0 ${
                  index === selectedMoveIndex
                    ? 'bg-primary/8 text-primary'
                    : 'text-foreground hover:bg-accent/50'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectMoveFolder(folder);
                }}
              >
                <div className="text-sm font-medium">{folder.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{folder.path}</div>
              </div>
            ))}
          </div>
        )}

        {showFileDropdown && (
          <div className="absolute right-0 bottom-full left-0 z-50 mb-2 max-h-48 overflow-y-auto rounded-xl border border-border bg-card shadow-lg">
            {filteredFiles.length === 0 && <div className="px-3 py-2 text-xs text-muted-foreground">{fileMentionStatus === 'loading' ? t('input.fileMentionLoading', { defaultValue: 'Searching files…' }) : fileMentionStatus === 'unavailable' ? t('input.fileMentionUnavailable', { defaultValue: 'File search unavailable. Try again.' }) : t('input.fileMentionEmpty', { defaultValue: 'No matching files. Try another filename or path.' })}</div>}
            {filteredFiles.map((file, index) => (
              <div
                key={file.path}
                className={`cursor-pointer touch-manipulation border-b border-border/30 px-4 py-3 last:border-b-0 ${
                  index === selectedFileIndex
                    ? 'bg-primary/8 text-primary'
                    : 'text-foreground hover:bg-accent/50'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file);
                }}
              >
                <div className="text-sm font-medium">{file.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{file.path}</div>
              </div>
            ))}
          </div>
        )}

        <CommandMenu
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          onSelect={onCommandSelect}
          onClose={onCloseCommandMenu}
          position={commandMenuPosition}
          isOpen={isCommandMenuOpen}
          frequentCommands={frequentCommands}
        />

        <PromptInput
          onSubmit={handleFormSubmit}
          status={isLoading ? 'streaming' : 'ready'}
          className={`flex min-h-0 flex-col overflow-y-auto ${largeEditor ? 'h-[80dvh] max-h-[80dvh]' : 'max-h-[50dvh]'} ${isTextareaExpanded ? 'chat-input-expanded' : ''}`}
          {...getRootProps()}
        >
          {isDragActive && (
            <div className="absolute inset-0 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/50 bg-primary/15">
              <div className="rounded-xl border border-border/30 bg-card p-4 shadow-lg">
                <svg className="mx-auto mb-2 h-8 w-8 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
                  />
                </svg>
                <p className="text-sm font-medium">{t('input.attachment.dropHere')}</p>
              </div>
            </div>
          )}
          {attachmentNotice && (
            <PromptInputHeader className="shrink-0">
              {/* A refused attachment is reported here. The desktop open panel
                  ignores `accept`, so the composer is handed files it cannot
                  take, and discarding them silently reads as a broken button. */}
              <div role="status" className="flex w-full items-start gap-2 rounded-xl border border-border bg-muted px-3 py-2 text-xs text-foreground">
                <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                <span className="flex-1">{attachmentNotice}</span>
                <button
                  type="button"
                  onClick={onDismissAttachmentNotice}
                  aria-label={t('input.attachment.dismiss')}
                  className="shrink-0 rounded-md p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <XIcon className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </PromptInputHeader>
          )}
          {attachedImages.length > 0 && (
            <PromptInputHeader className="shrink-0">
              <div className="rounded-xl bg-muted/40 p-2">
                <div className="flex flex-wrap gap-2">
                  {attachedImages.map((file, index) => (
                    <ImageAttachment
                      key={index}
                      file={file}
                      progress={attachmentUploadProgress?.get(file) ?? null}
                      onRemove={() => onRemoveImage(index)}
                    />
                  ))}
                </div>
              </div>
            </PromptInputHeader>
          )}

          {pastedTextBlocks.length > 0 && (
            <PromptInputHeader className="shrink-0">
              <div className="flex flex-wrap items-start justify-start gap-1.5">
                {pastedTextBlocks.map((block) => (
                  <div key={block.id} className="flex max-w-full min-w-0 items-start gap-1 rounded-md border border-border bg-muted/80 px-1.5 py-0.5 has-[details[open]]:w-full">
                    <details className="min-w-0 flex-1">
                      <summary className="cursor-pointer text-[11px] leading-5 text-muted-foreground">
                        {t('input.pastedText', { defaultValue: 'Pasted text' })} · {t('input.pastedLines', { count: block.text.split('\n').length, defaultValue: '{{count}} lines' })}
                      </summary>
                      <textarea value={block.text} readOnly={sealed} onChange={(event) => onUpdatePastedText?.(block.id, event.target.value)} aria-label={t('input.editPastedText', { defaultValue: 'Edit pasted text' })} className="mt-2 block h-32 w-full resize-y rounded-md border border-border bg-background p-2 font-mono text-xs" spellCheck={false} />
                    </details>
                    <button type="button" disabled={sealed} onClick={() => onRemovePastedText?.(block.id)} aria-label={t('input.removePastedText', { defaultValue: 'Remove pasted text' })} className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"><XIcon className="size-3.5" aria-hidden="true" /></button>
                  </div>
                ))}
              </div>
            </PromptInputHeader>
          )}

          {capabilities.attachments !== false && <input {...getInputProps()} />}

          <PromptInputBody className={`flex min-h-0 flex-col ${largeEditor ? 'flex-1' : 'shrink'}`}>
            {showEditorToggle && (
              <div className="absolute top-1 right-2 z-10">
                <PromptInputButton
                  type="button"
                  aria-label={largeEditor ? t('input.collapseEditor', { defaultValue: 'Collapse editor' }) : t('input.expandEditor', { defaultValue: 'Expand editor' })}
                  title={largeEditor ? t('input.collapseEditor', { defaultValue: 'Collapse editor' }) : t('input.expandEditor', { defaultValue: 'Expand editor' })}
                  aria-expanded={largeEditor}
                  onClick={toggleEditorSize}
                  className="h-7 w-7 text-muted-foreground"
                >
                  {largeEditor ? <Minimize2Icon aria-hidden="true" /> : <Maximize2Icon aria-hidden="true" />}
                </PromptInputButton>
              </div>
            )}
            <div className={`relative flex min-h-0 flex-col ${largeEditor ? 'flex-1' : 'shrink'}`}>
            <div ref={inputHighlightRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
              <div dir="auto" className={`chat-input-placeholder block w-full px-4 py-2 text-sm leading-6 wrap-break-word whitespace-pre-wrap ${voiceRange ? 'text-foreground' : 'text-transparent'} ${showEditorToggle ? 'pr-12' : ''}`}>
                {voiceRange ? <VoiceDraftText text={input} range={voiceRange} renderText={text => <LinkedText text={text} overlay="text" />} /> : <CommandText text={input} commands={recognizedCommands ?? [...filteredCommands, ...skillCommands]} overlay renderRest={text => <LinkedText text={text} overlay renderText={renderInputWithMentions} />} />}
              </div>
            </div>

            <PromptInputTextarea
              ref={attachInput}
              className={`min-h-0 overscroll-contain ${showEditorToggle ? 'pr-12' : ''} ${largeEditor ? 'max-h-none flex-1 sm:max-h-none' : 'max-h-[40dvh] shrink sm:max-h-[40dvh]'}`}
              readOnly={sealed}
              style={voiceRange ? { color: 'transparent', WebkitTextFillColor: 'transparent', caretColor: 'var(--foreground)' } : undefined}
              dir="auto"
              value={input}
              onChange={onInputChange}
              onClick={onTextareaClick}
              onKeyDown={event => onTextareaKeyDown(event, finishVoiceBeforeSubmit)}
              onPaste={onTextareaPaste}
              onScroll={(event) => onTextareaScrollSync(event.currentTarget)}
              onFocus={() => onInputFocusChange?.(true)}
              onBlur={() => onInputFocusChange?.(false)}
              onInput={onTextareaInput}
              placeholder={placeholder}
            />
            </div>
        </PromptInputBody>

        {textLinks(input).some(link => githubRepository(link.href)) && <div aria-label="Linked repositories" className="flex flex-wrap gap-1.5 px-4 pb-2 text-xs">
          {[...new Set(textLinks(input).filter(link => githubRepository(link.href)).map(link => link.href))].map(href => <ChatLink key={href} href={href} />)}
        </div>}
        <PromptInputFooter className="shrink-0 flex-wrap items-end gap-y-1">
          {/*
            Wraps rather than clips. This row carries attach, voice, two model
            controls and skills; `overflow-hidden` meant a narrow
            viewport silently cut the trailing ones off with nothing to show
            that they existed. Wrapping costs a second line on narrow screens
            and keeps every control reachable. Keep metadata-dependent slots
            mounted so loading cannot reposition the controls; the action group
            can wrap separately when a split pane leaves too little room.
          */}
          <PromptInputTools className="min-w-32 flex-1 basis-0 flex-wrap gap-y-1">
            {sessionLocationControl}

            {capabilities.attachments !== false && <PromptInputButton
              tooltip={{ content: t('input.attachImages') }}
              onClick={openImagePicker}
              disabled={composerFrozen}
              aria-label={t('input.attachImages')}
              className="shrink-0"
            >
              <PlusIcon />
            </PromptInputButton>}

            {onVoiceTranscript && voiceAvailable && (
              <VoiceInputButton state={voiceState} level={voiceLevel} onToggle={voiceToggle} disabled={composerFrozen} />
            )}

            {modelControl ?? <ModelAndReasoningPicker
              value={modelPreset}
              currentModel={displayedModel}
              presetOptions={modelPresetOptions}
              modelOptions={modelOptions}
              acpAgents={acpAgents}
              onSelectAcpAgent={onSelectAcpAgent}
              availabilityKnown={availabilityKnown}
              loading={modelPresetsLoading && !acpAgents?.length}
              onSelect={onSelectModelPreset}
              reasoningEffort={reasoningEffort}
              onSelectReasoningEffort={onSelectReasoningEffort}
            />}

            {!chatMode && capabilities.agentSetup !== false && <AgentConfigurationPicker
              value={modelPreset}
              options={modelPresetOptions}
              modelOptions={modelOptions}
              availabilityKnown={availabilityKnown}
              loading={modelPresetsLoading}
              openTrigger={modelPickerOpenTrigger}
              iconOnly
              onSelect={onSelectModelPreset}
            />}

            {!chatMode && (permissions ? (
              <PermissionModePicker
                permissions={permissions}
                onSelectMode={onSelectPermissionMode}
                busy={permissionsBusy}
                className="w-28 shrink-0"
              />
            ) : capabilities.agentSetup === false ? null : <div className="h-8 w-28 shrink-0" aria-hidden />)}

            {!chatMode && capabilities.skills !== false && <SkillPicker
              skills={skillCommands}
              onSelect={(skill, index) => onCommandSelect(skill, index, false)}
            />}

            {extraTools}
          </PromptInputTools>

          <div data-slot="prompt-input-actions" className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {capabilities.context !== false && <ContextUsageRing sessionState={sessionState} onClick={onShowTokenUsage} />}
            {(scheduleSessionId || onScheduleSessionNeeded) && <ScheduleSendControl
              sessionId={scheduleSessionId}
              resolveSessionId={onScheduleSessionNeeded ? () => onScheduleSessionNeeded(schedulePrompt) : undefined}
              model={sessionPinnedModel || modelPreset || ''}
              effort={reasoningEffort}
              prompt={schedulePrompt}
              disabled={composerFrozen || attachedImages.length > 0 || !hasDraftText || disposition.kind !== 'allow'}
              onScheduled={(scheduledPrompt) => { setScheduleRevision(value => value + 1); onScheduleSent?.(scheduledPrompt); }}
            />}
            {showSteer && (
              <PromptInputButton
                onClick={onSteer}
                disabled={!canSteer}
                data-run-control="steer"
                tooltip={{ content: t('input.queue.steerNow') }}
                aria-label={t('input.queue.steerNow')}
                className="shrink-0 rounded-full border border-border/70 bg-background/70 text-muted-foreground hover:border-primary/30 hover:text-foreground"
              >
                <ForwardIcon />
              </PromptInputButton>
            )}
            {canSubmitSideQuestion && (
              <PromptInputButton
                onClick={queueDraft}
                disabled={composerFrozen}
                tooltip={{ content: t('btw.title', { defaultValue: 'Side chat' }) }}
                aria-label={t('btw.title', { defaultValue: 'Side chat' })}
                data-run-control="side-chat"
                className="shrink-0 rounded-full border border-border/70 bg-background/70 text-muted-foreground hover:border-primary/30 hover:text-foreground"
              >
                <ArrowUpIcon />
              </PromptInputButton>
            )}
            {canSubmitCommand && (
              <PromptInputButton
                onClick={queueDraft}
                disabled={composerFrozen}
                tooltip={{ content: t('input.runCommand', { defaultValue: 'Run command' }) }}
                aria-label={t('input.runCommand', { defaultValue: 'Run command' })}
                data-run-control="command"
                className="shrink-0 rounded-full border border-border/70 bg-background/70 text-muted-foreground hover:border-primary/30 hover:text-foreground"
              >
                <ArrowUpIcon />
              </PromptInputButton>
            )}
            {canQueueDraft && (
              <PromptInputButton
                onClick={queueDraft}
                disabled={composerFrozen}
                tooltip={{ content: t('input.hintText.queue') }}
                aria-label={t('input.queue.sendNext')}
                data-run-control="queue"
                className="shrink-0 rounded-full border border-border/70 bg-background/70 text-muted-foreground hover:border-primary/30 hover:text-foreground"
              >
                <ArrowUpIcon />
              </PromptInputButton>
            )}
            {isLoading ? (
              <Tooltip
                content={(
                  <span className="flex items-center gap-1.5">
                    {t('input.stop')}
                    <kbd className="rounded border border-border px-1 text-[10px]">Esc</kbd>
                  </span>
                )}
                position="top"
              >
                <PromptInputSubmit
                  status="streaming"
                  onClick={onAbortSession}
                  aria-label={stopLabel}
                  title={stopLabel}
                  data-run-control="stop"
                  className="bg-foreground text-background shadow-sm hover:bg-foreground/90 active:bg-foreground/80"
                />
              </Tooltip>
            ) : (
              <PromptInputSubmit
                status="ready"
                onClick={
                  isRecording
                    ? (e: MouseEvent<HTMLButtonElement>) => {
                        e.preventDefault();
                        voiceStop({ send: true });
                      }
                    : undefined
                }
                disabled={composerFrozen || (isRecording ? false : isVoiceBusy ? true : !hasDraftText)}
                aria-label={t('input.send')}
                title={t('input.send')}
                data-run-control="send"
              >
                {isVoiceBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowUpIcon className="h-4 w-4" />
                )}
              </PromptInputSubmit>
            )}
          </div>
        </PromptInputFooter>
        {/* Opacity keeps the hint's space while typing. Give it its own row so
            even invisible translated text cannot squeeze the toolbar. */}
        {sendByCtrlEnter && (
          <div
            data-slot="prompt-input-submit-hint"
            className={`hidden min-w-0 shrink-0 px-3 pb-2 text-right text-xs wrap-anywhere text-muted-foreground/50 transition-opacity duration-200 lg:block ${
              input.trim() ? 'opacity-0' : 'opacity-100'
            }`}
          >
            {submitHint}
          </div>
        )}
      </PromptInput>
        {/* Queue help rides in the composer's bottom padding. Keeping it out of
            the form means a live draft cannot grow the composer while a run is
            active, which made the whole block jump when voice inserted text. */}
        {canQueueDraft && (
          <div
            data-slot="prompt-input-queue-hint"
            aria-live="polite"
            className="pointer-events-none absolute top-full right-3 hidden pt-1 text-right text-[11px] leading-3 text-muted-foreground/60 lg:block"
          >
            {t('input.hintText.queue')}
          </div>
        )}
      </div>}
    </div>
  );
}
