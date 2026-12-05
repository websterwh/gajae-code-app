import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Bot, Square } from 'lucide-react';

import { beginComposerOperation, isComposerSealed, subscribeComposerFreeze } from '../../shared/composerFreeze';
import type { Project, ProjectSession } from '../../types/app';
import { useEscapeToAbort } from '../chat/hooks/useEscapeToAbort';
import { CommandText } from '../chat/view/CommandText';
import { LinkedText, ChatLink, textLinks, githubRepository } from '../chat/view/LinkedText';
import ChatMessagesPane from '../chat/view/ChatMessagesPane';
import ModelAndReasoningPicker from '../chat/view/ModelAndReasoningPicker';
import { useUiPreferences } from '../../hooks/useUiPreferences';
import { useDurableComposerDraft } from '../chat/hooks/useDurableComposerDraft';
import { PROJECTS_QUERY_KEY } from '../../hooks/useProjectsQuery';

import { acpMessages } from './acpMessages';
import { acpRequest, type AcpEvent, type SessionView } from './acpClient';

export default function AcpConversation({ session, project }: { session: ProjectSession; project: Project }) {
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
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try { const next = await refresh(); if (alive) timer = setTimeout(poll, next.busy ? 250 : 2500); }
      catch (cause) { if (alive) { setError(cause instanceof Error ? cause.message : 'Could not load conversation.'); timer = setTimeout(poll, 5000); } }
    }
    void poll();
    return () => { alive = false; clearTimeout(timer); };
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
  async function send() {
    const original = prompt;
    const text = original.trim();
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
  const commands = [...(view?.configuration?.availableCommands ?? []), ...workflows.map(item => ({ name: item.id }))];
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
      createDiff={() => []} density={preferences.toolOutputDensity} showImagePreviews={preferences.showImagePreviews} />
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
      {view?.permissions.map(permission => <section key={permission.id} className="mb-3 rounded-xl border border-border bg-card p-4 text-sm">
        <p className="font-medium">{permission.request.title ?? permission.request.toolCall?.title ?? 'Agent permission request'}</p>
        {permission.request.description && <p className="mt-1 text-muted-foreground">{permission.request.description}</p>}
        <div className="mt-3 flex flex-wrap gap-2">{permission.request.options.map(option => <button key={option.optionId} disabled={pending} className="rounded-lg border border-border px-3 py-1.5 hover:bg-accent" onClick={() => { void action(() => acpRequest(route + '/permission', 'POST', { id: permission.id, optionId: option.optionId })); }}>{option.name}</button>)}
          <button disabled={pending} className="rounded-lg border border-border px-3 py-1.5 hover:bg-accent" onClick={() => { void action(() => acpRequest(route + '/permission', 'POST', { id: permission.id, optionId: null })); }}>Cancel</button></div>
      </section>)}
      {view?.hidden && <button disabled={pending} className="mb-2 text-sm text-primary" onClick={() => { void action(async () => { await acpRequest(route + '/restore', 'POST'); await client.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY }); }); }}>Restore conversation to reply</button>}
      {view?.archived && !view.hidden && <button disabled={pending} className="mb-2 text-xs text-muted-foreground hover:text-foreground" onClick={() => { void action(() => acpRequest(route + '/reconnect', 'POST')); }}>Reconnect agent to change model and settings</button>}
      <form className="rounded-2xl border border-border bg-card shadow-sm" onSubmit={event => { event.preventDefault(); followTail.current = true; void send(); }}>
        <div className="relative"><div ref={highlight} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-t-2xl px-4 pt-4 text-sm leading-6 break-words whitespace-pre-wrap text-transparent"><CommandText text={prompt} commands={commands} overlay renderRest={text => <LinkedText text={text} overlay />} /></div>
        <textarea aria-label="Message" placeholder="Message your agent…" className="min-h-24 w-full resize-none rounded-t-2xl bg-transparent px-4 pt-4 text-sm leading-6 outline-none" onScroll={event => { if (highlight.current) highlight.current.scrollTop = event.currentTarget.scrollTop; }} disabled={sealed} value={prompt} onChange={event => setPrompt(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && (preferences.sendByCtrlEnter ? event.ctrlKey || event.metaKey : !event.ctrlKey && !event.metaKey)) { event.preventDefault(); followTail.current = true; void send(); } }} /></div>
        {textLinks(prompt).some(link => githubRepository(link.href)) && <div aria-label="Linked repositories" className="flex flex-wrap gap-2 px-4 pb-2 text-xs">{[...new Set(textLinks(prompt).filter(link => githubRepository(link.href)).map(link => link.href))].map(href => <ChatLink key={href} href={href} />)}</div>}
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1" title="Agent Client Protocol"><Bot className="size-3.5" />{view?.agentName ?? view?.agentId ?? 'ACP'}</span>
          {currentModel && modelChoices.length > 0 && <ModelAndReasoningPicker value={'acp/' + encodeURIComponent(currentModel)} currentModel={'acp/' + encodeURIComponent(currentModel)} presetOptions={[]} modelOptions={modelChoices.map(model => ({ value: 'acp/' + encodeURIComponent(model.value), label: model.name }))} availabilityKnown loading={pending || view?.busy || view?.archived} allowDefault={false} showReasoning={false} reasoningEffort="default" onSelectReasoningEffort={() => {}} onSelect={async value => {
            const modelId = decodeURIComponent(value.slice(4));
            const changed = await action(() => nativeModel ? acpRequest(route + '/config', 'POST', { configId: nativeModel.id ?? nativeModel.configId, value: modelId }) : acpRequest(route + '/model', 'POST', { modelId }));
            if (!changed) throw new Error('Could not change the agent model.');
          }} />}
          {view?.configuration?.configOptions?.filter(option => option.type === 'select' && option !== nativeModel).map(option => <select key={option.id ?? option.configId} aria-label={option.name} className="max-w-52 rounded-lg bg-transparent p-1 hover:bg-accent" disabled={pending || view.busy || view.archived} value={option.currentValue} onChange={event => { const value = event.target.value; void action(() => acpRequest(route + '/config', 'POST', { configId: option.id ?? option.configId, value })); }}>{option.options?.flatMap(entry => entry.options ?? (entry.value !== undefined ? [{ value: entry.value, name: entry.name }] : [])).map(entry => <option key={entry.value} value={entry.value}>{entry.name}</option>)}</select>)}
          {!!commands.length && <select aria-label="Agent commands" value="" disabled={pending || view?.busy || view?.archived} className="max-w-40 rounded-lg bg-transparent p-1 hover:bg-accent" onChange={event => { setPrompt('/' + event.target.value + ' '); }}><option value="">Commands</option>{commands.map(command => <option key={command.name} value={command.name}>{command.name}</option>)}</select>}
          <div className="flex-1" />
          {view?.busy ? <button type="button" aria-label="Stop" disabled={pending} className="rounded-full bg-foreground p-2 text-background" onClick={() => { void action(() => acpRequest(route + '/cancel', 'POST')); }}><Square className="size-4" /></button> : <button type="submit" aria-label="Send" disabled={sealed || pending || view?.hidden || !draft.ready || !prompt.trim()} className="rounded-full bg-primary p-2 text-primary-foreground disabled:opacity-40"><ArrowUp className="size-4" /></button>}
        </div>
      </form>
    </div>
  </div>;
}
