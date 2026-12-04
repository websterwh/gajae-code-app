import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, Plus } from 'lucide-react';

import { PROJECTS_QUERY_KEY } from '../../hooks/useProjectsQuery';
import { acpRequest, type Agent, type Session } from '../acp/acpClient';

/** Agent selection only. Conversations themselves use the regular session route. */
export default function AcpPage({ workspace, onMenuClick, onSettings }: { workspace?: string; onMenuClick?: () => void; onSettings?: () => void }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [cwd, setCwd] = useState(workspace ?? '');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let alive = true;
    void Promise.all([acpRequest<{ agents: Agent[]; root: string }>('/agents'), acpRequest<{ sessions: Session[] }>('/sessions')]).then(([data, saved]) => {
      if (!alive) return;
      setAgents(data.agents); setSessions(saved.sessions.filter(session => !session.hidden)); setCwd(previous => previous || data.root);
    }).catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : 'Could not load agents.'); });
    return () => { alive = false; };
  }, []);
  async function create(agent: Agent) {
    setPending(true); setError('');
    try {
      const session = await acpRequest<Session>('/sessions', 'POST', { agentId: agent.id, cwd });
      await client.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
      navigate('/session/acp:' + session.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not start agent.'); }
    finally { setPending(false); }
  }
  return <main className="mx-auto flex h-full w-full max-w-3xl flex-col gap-5 overflow-auto px-6 py-8">
    <header className="flex items-center gap-3"><button type="button" onClick={onMenuClick} className="md:hidden">Menu</button><Bot className="size-5 text-muted-foreground" /><h1 className="text-lg font-semibold">Start an agent chat</h1></header>
    <p className="text-sm text-muted-foreground">Agent chats appear alongside your other conversations, with an ACP icon.</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <label className="text-sm">Workspace<input aria-label="Workspace directory" className="mt-2 w-full rounded-xl border border-input bg-background px-3 py-2" value={cwd} onChange={event => setCwd(event.target.value)} /></label>
    <div className="space-y-2">{agents.map(agent => <button type="button" key={agent.id} disabled={pending || !cwd.trim()} onClick={() => { void create(agent); }} className="flex w-full items-center gap-3 rounded-xl border border-border px-4 py-3 text-left hover:bg-accent disabled:opacity-50"><Bot className="size-4 text-muted-foreground" /><span className="flex-1 text-sm">{agent.name}</span><Plus className="size-4" /></button>)}</div>
    {!agents.length && <p className="text-sm text-muted-foreground">No agents installed.</p>}
    <button type="button" onClick={onSettings} className="self-start text-sm text-muted-foreground underline">Manage agents</button>
    {sessions.length > 0 && <section className="space-y-2 border-t border-border pt-5"><h2 className="text-xs font-medium text-muted-foreground">Recent agent chats</h2>{sessions.map(session => <button type="button" key={session.id} onClick={() => navigate('/session/acp:' + session.id)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-accent"><Bot className="size-3.5 text-muted-foreground" />{session.title || session.agentId}</button>)}</section>}
  </main>;
}
