import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bot } from 'lucide-react';

import { acpToolName } from '../../../shared/acpTools';
import { useProjectPermissions } from '../../hooks/useProjectPermissions';
import type { PermissionDecision, PendingPermissionRequest } from '../chat/types/types';
import ChatComposer from '../chat/view/ChatComposer';
import PermissionRequestsBanner from '../chat/view/PermissionRequestsBanner';
import { VoiceDraftInsertion, type VoiceRange } from '../chat/utils/voiceDraft';
import type { ToolOutputDensity } from '../chat/utils/toolOutputDensity';
import { beginComposerOperation, isComposerSealed, subscribeComposerFreeze } from '../../shared/composerFreeze';
import type { Project, ProjectSession } from '../../types/app';
import { useEscapeToAbort } from '../chat/hooks/useEscapeToAbort';
import ChatMessagesPane from '../chat/view/ChatMessagesPane';
import ModelAndReasoningPicker from '../chat/view/ModelAndReasoningPicker';
import { useUiPreferences } from '../../hooks/useUiPreferences';
import { isTouchOrMobileDevice } from '../../hooks/useDeviceSettings';
import { useDurableComposerDraft } from '../chat/hooks/useDurableComposerDraft';
import { isMobileShell } from '../../utils/mobileShell';
import { PROJECTS_QUERY_KEY } from '../../hooks/useProjectsQuery';

import { acpMessages } from './acpMessages';
import { acpRequest, type AcpEvent, type SessionView } from './acpClient';

/**
 * Behind another app on the phone nobody sees the answer arrive. The server
 * keeps the events, and an occasional read keeps it from retiring the session.
 */
const HIDDEN_POLL_MS = 60_000;
const pollDelay = (ms: number) => isMobileShell() && document.visibilityState === 'hidden' ? HIDDEN_POLL_MS : ms;

export default function AcpConversation({ session, project, density }: { session: ProjectSession; project: Project; density?: ToolOutputDensity }) {
  const id = session.id.slice(4);
  const route = '/sessions/' + encodeURIComponent(id);
  const client = useQueryClient();
  const [view, setView] = useState<SessionView | null>(null);
  const [workflows, setWorkflows] = useState<{ id: string; description?: string }[]>([]);
  const [events, setEvents] = useState<AcpEvent[]>([]);
  const draft = useDurableComposerDraft(project.projectId, session.id);
  const { input: prompt, setInput: setPrompt } = draft;
  const [error, setError] = useState('');
  const [loginInput, setLoginInput] = useState('');
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const sealed = useSyncExternalStore(subscribeComposerFreeze, isComposerSealed, () => false);
  const highlight = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const promptRef = useRef(prompt); promptRef.current = prompt;
  const voice = useMemo(() => new VoiceDraftInsertion(session.id), [session.id]);
  const [voiceRange, setVoiceRange] = useState<VoiceRange | undefined>();
  const voiceCaret = useRef<number | null>(null);
  const permissions = useProjectPermissions(project.projectId);
  useLayoutEffect(() => {
    if (voiceCaret.current === null) return;
    const position = voiceCaret.current; voiceCaret.current = null;
    textarea.current?.setSelectionRange(position, position);
  }, [prompt]);
  const applyVoice = (text: string) => {
    const next = voice.insert(promptRef.current, text);
    promptRef.current = next.value; setPrompt(next.value); setVoiceRange(next.range);
    voiceCaret.current = next.range.end;
    return next.value;
  };
  const cursor = useRef(0);
  const refreshTicket = useRef(0);
  const pane = useRef<HTMLDivElement>(null);
  const attachPane = useCallback((node: HTMLDivElement | null) => { pane.current = node; }, []);
  const { preferences } = useUiPreferences();
  useEffect(() => {
    let alive = true;
    void acpRequest<{ workflows: { id: string; description?: string }[] }>('/workflows').then(data => { if (alive) setWorkflows(Array.isArray(data.workflows) ? data.workflows : []); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const previousTitle = useRef<string | undefined>(undefined);
  const refresh = useCallback(async () => {
    const ticket = ++refreshTicket.current;
    const next = await acpRequest<SessionView>(route + '?after=' + cursor.current);
    if (ticket !== refreshTicket.current) return next;
    cursor.current = Math.max(cursor.current, ...next.events.map(event => event.seq));
    setView(next);
    setEvents(previous => {
      if (!next.events.length) return previous;
      const merged = new Map(previous.map(event => [event.seq, event]));
      for (const event of next.events) merged.set(event.seq, event);
      return [...merged.values()].filter(event => event.seq >= next.firstSeq).sort((a, b) => a.seq - b.seq);
    });
    if (next.title !== previousTitle.current) {
      previousTitle.current = next.title;
      void client.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
    }
    return next;
  }, [client, route]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      timer = undefined;
      try { const next = await refresh(); if (alive) timer = setTimeout(poll, pollDelay(next.busy ? 250 : 2500)); }
      catch (cause) { if (alive) { setError(cause instanceof Error ? cause.message : 'Could not load conversation.'); timer = setTimeout(poll, pollDelay(5000)); } }
    }
    // No timer means a read is in flight, and it picks its own next delay.
    const pollOnReturn = () => {
      if (!isMobileShell() || document.visibilityState === 'hidden' || timer === undefined) return;
      clearTimeout(timer);
      void poll();
    };
    void poll();
    document.addEventListener('visibilitychange', pollOnReturn);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', pollOnReturn); };
  }, [refresh]);
  const messages = useMemo(() => acpMessages(events, Boolean(view?.busy)), [events, view?.busy]);
  const followTail = useRef(true);
  useEffect(() => { if (followTail.current && pane.current) pane.current.scrollTop = pane.current.scrollHeight; }, [messages]);
  async function action(run: () => Promise<unknown>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true); setError('');
    try { await run(); await refresh(); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'ACP request failed.'); return false; }
    finally { pendingRef.current = false; setPending(false); }
  }
  async function send(override?: string) {
    const original = override ?? promptRef.current;
    let text = original.trim();
    if (text === '/retry') {
      const previous = [...messages].reverse().find(message => message.type === 'user' && message.content?.trim());
      if (!previous?.content) { setError('There is no previous message to retry.'); return; }
      text = previous.content;
    }
    if (sealed || !text || pending || !draft.ready || view?.hidden || view?.busy) return;
    const release = beginComposerOperation('send');
    if (!release) return;
    try { await action(async () => {
      let ready = view;
      if (ready?.archived) ready = await acpRequest<SessionView>(route + '/reconnect', 'POST');
      if (!ready?.remoteId) await acpRequest(route + '/start', 'POST');
      const slash = text.match(/^\/([a-z-]+)\s+([\s\S]+)$/);
      const workflow = slash && workflows.some(item => item.id === slash[1]) ? slash[1] : null;
      await acpRequest(route + '/prompt', 'POST', { text: workflow && slash ? slash[2] : text, ...(workflow ? { workflow } : {}) }); setPrompt(current => current === original ? '' : current);
    }); } finally { release(); }
  }
  useEscapeToAbort(Boolean(view?.busy) && !pending, () => { void action(() => acpRequest(route + '/cancel', 'POST')); });
  const commands = [{ name: 'retry' }, ...(view?.configuration?.availableCommands ?? []), ...workflows.map(item => ({ name: item.id }))];
  const nativeModel = view?.configuration?.configOptions?.find(option => option.type === 'select' && (option.category === 'model' || option.id === 'model' || option.configId === 'model' || option.name.toLowerCase() === 'model'));
  const modelChoices = nativeModel ? nativeModel.options?.flatMap(entry => entry.options ?? (entry.value !== undefined ? [{ value: entry.value, name: entry.name }] : [])) ?? [] : view?.configuration?.models?.availableModels.map(model => ({ value: model.modelId, name: model.name })) ?? [];
  const currentModel = nativeModel?.currentValue ?? view?.configuration?.models?.currentModelId;
  return <div className="flex h-full min-h-0 flex-col">
    <ChatMessagesPane scrollContainerRef={pane} attachScrollContainer={attachPane}
      onWheel={() => { const node = pane.current; if (node) followTail.current = node.scrollHeight - node.scrollTop - node.clientHeight < 100; }} onTouchMove={() => { followTail.current = false; }}
      recognizedCommands={commands}
      isLoadingSessionMessages={!view && !error} isProcessing={Boolean(view?.busy)} chatMessages={messages} visibleMessages={messages}
      selectedSession={session} currentSessionId={session.id} provider="acp" selectedProject={project}
      isLoadingMoreMessages={false} totalMessages={messages.length} loadAllMessages={() => {}} allMessagesLoaded isLoadingAllMessages={false} loadAllJustFinished={false} showLoadAllOverlay={false}
      createDiff={() => []} density={density ?? preferences.toolOutputDensity} showImagePreviews={preferences.showImagePreviews} />
    <div className="mx-auto w-full max-w-5xl shrink-0 px-3 pb-4 sm:px-6">
      {draft.persistence.phase === 'error' && <p role="alert" className="mb-2 text-sm text-destructive">Draft could not be saved. <button onClick={() => { void draft.retryPersistence(); }}>Retry saving</button></p>}
      {error && <p role="alert" className="mb-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{error}</p>}
      {view && !view.archived && !view.remoteId && <section className="mb-3 space-y-2 rounded-xl border border-border p-3 text-sm">
        <p className="text-muted-foreground">Connect to your agent using an existing login or sign in.</p>
        <button disabled={pending || view.busy} className="rounded-lg border border-border px-3 py-1.5 hover:bg-accent" onClick={() => { void action(() => acpRequest(route + '/start', 'POST')); }}>Use existing login</button>
        {view.info?.authMethods?.map(method => <button key={method.id} disabled={pending || view.busy} className="ml-2 rounded-lg border border-border px-3 py-1.5 hover:bg-accent" onClick={() => {
          if (method.type === 'terminal' && !window.confirm('Run interactive login with appended arguments ' + JSON.stringify(method.args ?? []) + ' and environment names ' + (method.envNames ?? []).join(', ') + '?')) return;
          void action(() => acpRequest(route + '/start', 'POST', { methodId: method.id, confirmed: method.type === 'terminal' }));
        }}>{method.name}</button>)}
        {view.login && <><pre className="max-h-48 overflow-auto rounded-lg bg-muted p-2 text-xs whitespace-pre-wrap">{view.login.output || 'Waiting for agent…'}</pre><form className="flex gap-2" onSubmit={event => { event.preventDefault(); const text = loginInput + '\r'; setLoginInput(''); void action(() => acpRequest(route + '/login/input', 'POST', { text })); }}><input type="password" aria-label="Terminal login input" autoComplete="off" value={loginInput} onChange={event => setLoginInput(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-2" /><button disabled={pending || view.login.done} className="rounded-lg border border-border px-3 py-1.5">Enter</button></form></>}
      </section>}
      <PermissionRequestsBanner pendingPermissionRequests={(view?.permissions ?? []).map(permission => ({
        requestId: permission.id, toolName: acpToolName(permission.request.toolCall),
        input: permission.request.toolCall?.rawInput ?? permission.request.description,
        context: { title: permission.request.title ?? permission.request.toolCall?.title, options: ['allow_once', 'reject_once', ...(acpToolName(permission.request.toolCall) !== 'agent_tool' || permission.request.options.some(option => option.kind === 'allow_always') ? ['allow_always'] : []), ...(permission.request.options.some(option => option.kind === 'reject_always') ? ['reject_always'] : [])] },
      } satisfies PendingPermissionRequest))} handlePermissionDecision={(ids, decision: PermissionDecision) => {
        void action(async () => {
          for (const id of typeof ids === 'string' ? [ids] : ids) {
            const permission = view?.permissions.find(item => item.id === id);
            if (!permission) continue;
            const kind = (decision.allow ? 'allow' : 'reject') + (decision.always ? '_always' : '_once');
            const option = permission.request.options.find(item => item.kind === kind)
              ?? permission.request.options.find(item => item.kind === (decision.allow ? 'allow_once' : 'reject_once'));
            if (decision.allow && !option) throw new Error('Agent did not offer an approval option.');
            await acpRequest(route + '/permission', 'POST', { id, optionId: option?.optionId ?? null, always: decision.allow && decision.always === true });
          }
        });
      }} />
      {!!view?.permissions.length && <button type="button" disabled={pending} className="mb-2 text-xs text-muted-foreground hover:text-foreground" onClick={() => { void action(async () => { await Promise.all(view.permissions.map(permission => acpRequest(route + '/permission', 'POST', { id: permission.id, optionId: null }))); }); }}>Skip all</button>}
      {view?.hidden && <button disabled={pending} className="mb-2 text-sm text-primary" onClick={() => { void action(async () => { await acpRequest(route + '/restore', 'POST'); await client.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY }); }); }}>Restore conversation to reply</button>}
      {view?.archived && !view.hidden && <button disabled={pending} className="mb-2 text-xs text-muted-foreground hover:text-foreground" onClick={() => { void action(() => acpRequest(route + '/reconnect', 'POST')); }}>Reconnect agent to change model and settings</button>}
      <ChatComposer
        capabilities={{ attachments: false, agentSetup: false, skills: false, queue: false, context: false }}
        composerFrozen={pending || !draft.ready || Boolean(view?.hidden)} voiceOwnerKey={session.id}
        draftPersistence={draft.persistence} onRetryDraftPersistence={draft.retryPersistence}
        pendingPermissionRequests={[]} handlePermissionDecision={() => {}}
        isLoading={Boolean(view?.busy)} onAbortSession={() => { void action(() => acpRequest(route + '/cancel', 'POST')); }}
        sessionState={null} onShowTokenUsage={() => {}} onSteer={() => {}}
        onSubmit={event => { event.preventDefault(); followTail.current = true; void send(); }}
        isDragActive={false} onEditQueuedDraft={() => {}} onDeleteQueuedDraft={() => {}} onMoveQueuedDraft={() => {}} queuedDrafts={[]} attachedImages={[]} onRemoveImage={() => {}} attachmentNotice={null} onDismissAttachmentNotice={() => {}}
        showFileDropdown={false} filteredFiles={[]} selectedFileIndex={0} onSelectFile={() => {}}
        recognizedCommands={commands} filteredCommands={[]} skillCommands={[]} selectedCommandIndex={0} onCommandSelect={() => {}} onCloseCommandMenu={() => {}} isCommandMenuOpen={false} frequentCommands={[]}
        getRootProps={props => props ?? {} as never} getInputProps={props => props ?? {} as never} openImagePicker={() => {}}
        inputHighlightRef={highlight} textareaRef={textarea} input={prompt} renderInputWithMentions={text => text}
        onInputChange={event => { promptRef.current = event.target.value; setPrompt(event.target.value); setVoiceRange(undefined); if (voice.active) voice.anchor(event.target.value, event.target.selectionStart, event.target.selectionEnd, true); }}
        onTextareaClick={event => { if (voice.active) voice.anchor(promptRef.current, event.currentTarget.selectionStart, event.currentTarget.selectionEnd, true); }}
        onTextareaKeyDown={(event, beforeSubmit) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey || (!isTouchOrMobileDevice() && !preferences.sendByCtrlEnter))) { event.preventDefault(); if (!beforeSubmit?.()) { followTail.current = true; void send(); } } }}
        onTextareaPaste={() => {}} onTextareaInput={() => {}} onTextareaScrollSync={target => { if (highlight.current) highlight.current.scrollTop = target.scrollTop; }}
        placeholder="Message your agent…" isTextareaExpanded={false} sendByCtrlEnter={preferences.sendByCtrlEnter}
        onVoiceStart={() => { voice.committed = ''; voice.transcript = ''; voice.anchor(promptRef.current, textarea.current?.selectionStart, textarea.current?.selectionEnd); setVoiceRange(undefined); }}
        onVoicePartial={applyVoice} onVoiceReset={() => { const restored = voice.reset(promptRef.current); promptRef.current = restored; setPrompt(restored); setVoiceRange(undefined); }}
        onVoiceTranscript={(text, shouldSend) => { const next = applyVoice(text); voice.active = false; if (shouldSend) void send(next); }} voiceRange={voiceRange}
        permissions={permissions.permissions} permissionsBusy={permissions.isSettingMode}
        onSelectPermissionMode={async update => { await permissions.setMode(update); await action(() => acpRequest(route + '/apply-permissions', 'POST')); }}
        sessionLocationControl={<span className="flex items-center gap-1 text-xs text-muted-foreground" title="Agent Client Protocol"><Bot className="size-3.5" />{view?.agentName ?? view?.agentId ?? 'ACP'}</span>}
        modelControl={currentModel && modelChoices.length > 0 ? <ModelAndReasoningPicker value={'acp/' + encodeURIComponent(currentModel)} currentModel={'acp/' + encodeURIComponent(currentModel)} presetOptions={[]} modelOptions={modelChoices.map(model => ({ value: 'acp/' + encodeURIComponent(model.value), label: model.name || model.value }))} availabilityKnown loading={pending || view?.busy || view?.archived} allowDefault={false} showReasoning={false} reasoningEffort="default" onSelectReasoningEffort={() => {}} onSelect={async value => {
          const modelId = decodeURIComponent(value.slice(4));
          const changed = await action(() => nativeModel ? acpRequest(route + '/config', 'POST', { configId: nativeModel.id ?? nativeModel.configId, value: modelId }) : acpRequest(route + '/model', 'POST', { modelId }));
          if (!changed) throw new Error('Could not change the agent model.');
        }} /> : <span className="text-xs text-muted-foreground">{view ? 'Agent-managed model' : 'Connecting…'}</span>}
        extraTools={<>{view?.configuration?.configOptions?.filter(option => option.type === 'select' && option !== nativeModel && option.options?.length).map(option => <label key={option.id ?? option.configId} className="flex h-8 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground hover:bg-accent"><span className="sr-only">{option.name}</span><select aria-label={option.name || option.id || 'Agent setting'} className="max-w-40 bg-transparent outline-none" disabled={pending || view.busy || view.archived} value={option.currentValue} onChange={event => { const value = event.target.value; void action(() => acpRequest(route + '/config', 'POST', { configId: option.id ?? option.configId, value })); }}>{option.options?.flatMap(entry => entry.options ?? (entry.value !== undefined ? [{ value: entry.value, name: entry.name }] : [])).map(entry => <option key={entry.value} value={entry.value}>{entry.name || entry.value}</option>)}</select></label>)}</>}
      />
      {!view?.busy && messages.some(message => message.type === 'user') && (messages.at(-1)?.type === 'error' || events.at(-1)?.payload.stopReason === 'cancelled') && <button type="button" disabled={pending || sealed} className="mt-1 text-xs text-primary hover:underline" onClick={() => { void send('/retry'); }}>Retry</button>}
    </div>
  </div>;
}
