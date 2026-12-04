import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { authenticatedFetch } from '../../utils/api';

type Agent = { id: string; name: string; version?: string; source?: string };
type Permission = { id: string; request: { title?: string; description?: string; toolCall?: { title?: string }; options: { optionId: string; name: string }[] } };
type ConfigOption = { category?: string; id?: string; configId?: string; name: string; type: string; currentValue: string; options?: { value?: string; name: string; options?: { value: string; name: string }[] }[] };
type Session = { id: string; agentId: string; cwd: string; busy: boolean; archived?: boolean; remoteId: string | null; info?: { authMethods?: { id: string; name: string; description?: string; type?: string; args?: string[]; envNames?: string[] }[] }; login?: { output: string; done: boolean } | null; permissions: Permission[]; usage?: { used?: number; size?: number; cost?: { amount?: number; currency?: string } }; configuration?: { configOptions?: ConfigOption[]; availableCommands?: { name: string; description?: string }[]; models?: { currentModelId: string; availableModels: { modelId: string; name: string }[] } } };
type Event = { seq: number; kind: string; payload: { text?: string; message?: string; stopReason?: string; update?: { sessionUpdate?: string; title?: string; status?: string; messageId?: string; content?: { type?: string; text?: string } | { type?: string; text?: string }[] } } };
type SessionView = Session & { events: Event[]; firstSeq: number };

async function request<T>(suffix: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await authenticatedFetch('/api/acp' + suffix, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'ACP request failed');
  return data as T;
}

export default function AcpPage({ workspace, onMenuClick, onSettings }: { workspace?: string; onMenuClick?: () => void; onSettings?: () => void }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agent, setAgent] = useState('');
  const [cwd, setCwd] = useState(workspace ?? '');
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selected, setSelected] = useState('');
  const [view, setView] = useState<SessionView | null>(null);
  const [resumeId, setResumeId] = useState('');
  const [workflows, setWorkflows] = useState<{ id: string; description: string }[]>([]);
  const [workflow, setWorkflow] = useState('');
  const [loginInput, setLoginInput] = useState('');
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let alive = true;
    void request<{ agents: Agent[]; root: string; registryEnabled?: boolean }>('/agents').then((data) => {
      if (!alive) return;
      setAgents(data.agents);
      setAgent(data.agents[0]?.id || '');
      setCwd((previous) => previous || data.root);
    }).catch((err: Error) => { if (alive) setError(err.message); });
    void request<{ workflows: { id: string; description: string }[] }>('/workflows').then((data) => { if (alive) setWorkflows(data.workflows); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [data, available] = await Promise.all([request<{ sessions: Session[] }>('/sessions'), request<{ agents: Agent[]; root: string }>('/agents')]);
        if (!alive) return;
        setSessions(data.sessions);
        setAgents(available.agents);
        setAgent((previous) => available.agents.some((item) => item.id === previous) ? previous : available.agents[0]?.id || '');
        if (selected) {
          if (!data.sessions.some((item) => item.id === selected)) {
            setSelected('');
            setView(null);
          } else {
            const detail = await request<SessionView>('/sessions/' + encodeURIComponent(selected));
            if (alive) setView(detail);
          }
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : 'ACP refresh failed');
      } finally {
        if (alive) timer = setTimeout(() => { void refresh(); }, 1200);
      }
    }
    void refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [selected]);

  async function action(run: () => Promise<unknown>) {
    setSending(true);
    setError('');
    try { await run(); }
    catch (err) { setError(err instanceof Error ? err.message : 'ACP request failed'); }
    finally { setSending(false); }
  }

  const current = view?.id === selected ? view : null;
  const route = '/sessions/' + encodeURIComponent(selected);
  const hasNativeModelOption = current?.configuration?.configOptions?.some(option => option.type === 'select'
    && (option.category === 'model' || option.id === 'model' || option.configId === 'model' || option.name.trim().toLowerCase() === 'model'));
  const lines: { key: number; label: string; text: string; messageId?: string }[] = [];
  for (const event of current?.events ?? []) {
    const update = event.payload.update;
    const kind = update?.sessionUpdate || event.kind;
    if (kind === 'permission') continue;
    const value = (Array.isArray(update?.content) ? update.content.map((part) => part.text ?? '').join('') : update?.content?.text) ?? event.payload.text ?? event.payload.message ?? update?.title ?? event.payload.stopReason ?? update?.status ?? '';
    const messageId = update?.messageId;
    if (messageId && ['agent_message', 'agent_thought', 'user_message', 'agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk'].includes(kind)) {
      const existing = lines.find((line) => line.messageId === messageId);
      if (existing) {
        existing.text = kind.endsWith('_chunk') ? existing.text + value : value;
        continue;
      }
      lines.push({ key: event.seq, label: kind.replace(/_chunk$/, ''), text: value, messageId });
      continue;
    }
    if (!value) continue;
    const previous = lines[lines.length - 1];
    if (previous?.label === kind && (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk')) previous.text += value;
    else lines.push({ key: event.seq, label: kind, text: value });
  }

  return (
    <main className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4 text-sm">
      <header className="flex items-center justify-between">
        <button type="button" onClick={onMenuClick} className="rounded border px-2 py-1 md:hidden">Menu</button>
        <h1 className="text-lg font-semibold">ACP agents (experimental)</h1>
        <a href="https://agentclientprotocol.com/registry" target="_blank" rel="noreferrer" className="underline">Agent registry</a>
        <Link to="/" className="underline">Native Gajae chat</Link>
      </header>
      <p className="text-muted-foreground">Agents run on your server in the selected workspace. Session history is saved when persistence is enabled. Archived sessions can be reopened using agent-owned history.</p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!agents.length && <p>No ACP agents installed. Open ACP settings to install one.</p>}
      <button type="button" className="self-start rounded border px-3 py-2" onClick={onSettings}>Manage agents in Settings</button>
      {workspace && <button type="button" className="self-start rounded border px-2 py-1" onClick={() => setCwd(workspace)}>Use selected project</button>}
      <form className="flex flex-wrap gap-2" onSubmit={(event) => {
        event.preventDefault();
        void action(async () => {
          const result = await request<Session>('/sessions', 'POST', { agentId: agent, cwd, ...(resumeId.trim() ? { resumeId: resumeId.trim() } : {}) });
          setView(null);
          setSelected(result.id);
        });
      }}>
        <select aria-label="Agent" className="rounded border bg-background p-2" value={agent} onChange={(event) => setAgent(event.target.value)}>
          {agents.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <input aria-label="Workspace directory" className="min-w-0 flex-1 rounded border bg-background p-2" value={cwd} onChange={(event) => setCwd(event.target.value)} />
        <input aria-label="Existing agent session ID" placeholder="Resume ID (optional)" className="rounded border bg-background p-2" value={resumeId} onChange={(event) => setResumeId(event.target.value)} />
        <button type="submit" className="rounded border px-3 py-2" disabled={!agent || sending}>New ACP session</button>
      </form>
      <div className="flex flex-wrap gap-2">
        {sessions.map((item) => <button key={item.id} type="button" aria-pressed={selected === item.id} className="rounded border px-2 py-1" onClick={() => { setView(null); setSelected(item.id); }}>
          {item.agentId} · {item.cwd} · {item.archived ? 'Archived' : item.busy ? 'Running' : 'Idle'}
        </button>)}
      </div>
      {current && <>
        <div className="flex flex-wrap gap-2">
          {current.archived && current.remoteId && <button type="button" className="rounded border px-2 py-1" disabled={sending} onClick={() => { void action(async () => { const resumed = await request<Session>('/sessions', 'POST', { agentId: current.agentId, cwd: current.cwd, resumeId: current.remoteId }); setResumeId(current.remoteId ?? ''); setView(null); setSelected(resumed.id); }); }}>Resume archived session</button>}
          <button type="button" className="rounded border px-2 py-1" disabled={current.archived || !current.busy || sending} onClick={() => { void action(() => request(route + '/cancel', 'POST')); }}>Stop</button>
          {!current.archived && current.remoteId && <button type="button" className="rounded border px-2 py-1" disabled={sending || current.busy} onClick={() => { void action(() => request(route + '/archive', 'POST')); }}>Archive session</button>}
          <button type="button" className="rounded border px-2 py-1" disabled={sending} onClick={() => { if (!window.confirm('Delete this app conversation history?')) return; void action(async () => { await request(route, 'DELETE'); setSelected(''); setView(null); }); }}>{current.archived ? 'Delete history' : 'Close and delete session'}</button>
          {!current.archived && !current.remoteId && !current.busy && <>
            <button type="button" className="rounded border px-2 py-1" disabled={sending} onClick={() => { void action(() => request(route + '/start', 'POST', { ...(resumeId.trim() ? { resumeId: resumeId.trim() } : {}) })); }}>Use existing login</button>
            {current.info?.authMethods?.map((method) => <button key={method.id} type="button" title={method.description} className="rounded border px-2 py-1" disabled={sending} onClick={() => { if (method.type === 'terminal' && !window.confirm('Run interactive login with appended arguments ' + JSON.stringify(method.args ?? []) + ' and environment names ' + (method.envNames ?? []).join(', ') + '?')) return; void action(() => request(route + '/start', 'POST', { methodId: method.id, confirmed: method.type === 'terminal', ...(resumeId.trim() ? { resumeId: resumeId.trim() } : {}) })); }}>{method.name}</button>)}
          </>}
        </div>
        {current.login && <section className="space-y-2 rounded border p-3">
          <p className="font-semibold">Interactive agent login</p>
          <p className="text-muted-foreground">Follow the agent's instructions. Open any official sign-in URL in your browser, then enter the code if requested. Terminal output is not saved in conversation history.</p>
          <pre className="max-h-80 overflow-auto rounded bg-muted p-2 font-mono text-xs" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{current.login.output || 'Waiting for agent…'}</pre>
          <form className="flex gap-2" onSubmit={(event) => {
            event.preventDefault();
            const text = loginInput + '\r';
            setLoginInput('');
            void action(() => request(route + '/login/input', 'POST', { text }));
          }}>
            <input type="password" autoComplete="off" aria-label="Terminal login input" className="min-w-0 flex-1 rounded border bg-background p-2" value={loginInput} onChange={(event) => setLoginInput(event.target.value)} />
            <button type="submit" className="rounded border px-2 py-1" disabled={sending || current.login.done}>Enter</button>
          </form>
          <div className="flex flex-wrap gap-2">
            {([['Up', '\x1b[A'], ['Down', '\x1b[B'], ['Left', '\x1b[D'], ['Right', '\x1b[C'], ['Tab', '\t'], ['Escape', '\x1b'], ['Ctrl-C', '\x03']] as const).map(([name, text]) => <button key={name} type="button" className="rounded border px-2 py-1" disabled={sending || current.login?.done} onClick={() => { void action(() => request(route + '/login/input', 'POST', { text })); }}>{name}</button>)}
          </div>
        </section>}
        {current.usage && <p className="text-muted-foreground">Context: {current.usage.used ?? '—'} / {current.usage.size ?? '—'} tokens {current.usage.cost?.amount !== undefined ? ' · ' + current.usage.cost.amount + ' ' + (current.usage.cost.currency ?? '') : ''}</p>}
        {current.configuration?.models && !hasNativeModelOption && <label>Model{' '}
          <select className="rounded border bg-background p-1" disabled={sending || current.busy || current.archived} value={current.configuration.models.currentModelId} onChange={(event) => {
            const modelId = event.target.value;
            void action(() => request(route + '/model', 'POST', { modelId }));
          }}>
            {current.configuration.models.availableModels.map((model) => <option key={model.modelId} value={model.modelId}>{model.name}</option>)}
          </select>
        </label>}
        {current.remoteId && <p className="text-muted-foreground">Agent session ID: {current.remoteId}</p>}
        <div className="flex flex-wrap gap-2">
          {current.configuration?.configOptions?.filter((option) => option.type === 'select').map((option) => <label key={option.id ?? option.configId}>
            {option.name}{' '}
            <select className="rounded border bg-background p-1" disabled={sending || current.busy || current.archived} value={option.currentValue} onChange={(event) => {
              const value = event.target.value;
              void action(async () => { await request(route + '/config', 'POST', { configId: option.id ?? option.configId, value }); });
            }}>
              {option.options?.flatMap((entry) => entry.options ?? (entry.value !== undefined ? [{ value: entry.value, name: entry.name }] : [])).map((entry) => <option key={entry.value} value={entry.value}>{entry.name}</option>)}
            </select>
          </label>)}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto rounded border p-3" role="log" aria-label="Agent conversation">
          {current.firstSeq > 1 && <p>Older events were trimmed from this preview.</p>}
          {lines.map((line) => <article key={line.key} className="rounded border p-2">
            <div className="font-medium text-muted-foreground">{line.label.replace(/_/g, ' ')}</div>
            <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>{line.text}</div>
          </article>)}
          {current.busy && <p>Agent running…</p>}
        </div>
        {current.permissions.map((permission) => <section key={permission.id} className="rounded border p-3">
          <p className="font-medium">{permission.request.title ?? permission.request.toolCall?.title ?? 'Agent permission request'}</p>
          <div className="flex flex-wrap gap-2">
            {permission.request.description && <p>{permission.request.description}</p>}
            {permission.request.options.map((option) => <button key={option.optionId} type="button" className="rounded border px-2 py-1" disabled={sending} onClick={() => { void action(() => request(route + '/permission', 'POST', { id: permission.id, optionId: option.optionId })); }}>{option.name}</button>)}
            <button type="button" className="rounded border px-2 py-1" disabled={sending} onClick={() => { void action(() => request(route + '/permission', 'POST', { id: permission.id, optionId: null })); }}>Cancel request</button>
          </div>
        </section>)}
        {!!current.configuration?.availableCommands?.length && <select aria-label="Agent slash commands" className="self-start rounded border bg-background p-1" value="" disabled={current.archived || current.busy} onChange={(event) => { setWorkflow(''); setPrompt('/' + event.target.value + ' '); }}>
          <option value="">Agent commands</option>
          {current.configuration.availableCommands.map((command) => <option key={command.name} value={command.name}>{command.name} — {command.description}</option>)}
        </select>}
        {!!workflows.length && <label>Gajae workflow (adapted for ACP){' '}
          <select className="rounded border bg-background p-1" disabled={current.archived || current.busy} value={workflow} onChange={(event) => setWorkflow(event.target.value)}>
            <option value="">Normal chat</option>
            {workflows.map((item) => <option key={item.id} value={item.id}>{item.id} — {item.description}</option>)}
          </select>
        </label>}
        <form className="flex gap-2" onSubmit={(event) => {
          event.preventDefault();
          void action(async () => {
            const slash = prompt.match(/^\/([a-z-]+)\s+([\s\S]+)$/);
            const selectedWorkflow = workflow || (slash && workflows.some((item) => item.id === slash[1]) ? slash[1] : '');
            await request(route + '/prompt', 'POST', { text: selectedWorkflow && !workflow && slash ? slash[2] : prompt, ...(selectedWorkflow ? { workflow: selectedWorkflow } : {}) });
            setPrompt('');
            setWorkflow('');
          });
        }}>
          <textarea aria-label="Prompt" className="min-w-0 flex-1 rounded border bg-background p-2" value={prompt} onChange={(event) => setPrompt(event.target.value)} />
          <button type="submit" className="rounded border px-3 py-2" disabled={current.archived || !current.remoteId || current.busy || sending || !prompt.trim()}>Send</button>
        </form>
      </>}
    </main>
  );
}
