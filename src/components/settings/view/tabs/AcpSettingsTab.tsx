import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { authenticatedFetch } from '../../../../utils/api';

type Agent = { id: string; name: string; version?: string; source?: string };
type Catalog = Agent & { description: string; choices: { kind: string; package: string }[] };
type Settings = { enabled: boolean; supported: boolean };
const input = 'w-full rounded border bg-background p-2';
const button = 'rounded border px-3 py-2 disabled:opacity-50';

async function request<T>(route: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await authenticatedFetch('/api/acp' + route, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'ACP request failed');
  return result as T;
}

function LegacyAcpSettingsTab() {
  const query = useQueryClient();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [catalog, setCatalog] = useState<Catalog[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [v2, setV2] = useState(false);
  const [custom, setCustom] = useState('{"id":"my-agent","name":"My agent","command":"my-agent","args":["acp"]}');
  const refresh = useCallback(async () => {
    const state = await request<Settings>('/settings');
    setSettings(state);
    const result = await request<{ agents: Agent[] }>('/agents');
    setAgents(result.agents);
    await query.invalidateQueries({ queryKey: ['acp-agents-available'] });
  }, [query]);
  useEffect(() => { void refresh().catch((err: Error) => setError(err.message)); }, [refresh]);
  async function action(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try { await fn(); await refresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'ACP request failed'); }
    finally { setBusy(false); }
  }
  return <section className="space-y-4 text-sm">
    <h3 className="text-lg font-semibold">ACP agents</h3>
    <p className="text-muted-foreground">Choose ACP in the conversation model picker to start an agent chat in your workspace.</p>
    <p className="text-muted-foreground">Use external coding agents through the Agent Client Protocol. Installed agents execute with server privileges. Only enable agents you trust.</p>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {!settings ? <p>Loading…</p> : !settings.supported ? <p>ACP is unavailable on this server.</p> : <>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(event) => {
          const enabled = event.target.checked;
          void action(() => request('/settings', 'PUT', { enabled, confirmed: enabled }));
        }} /> Enable ACP
      </label>
      {settings.enabled && <>
        <div className="space-y-2 rounded border p-3">
          <h4 className="font-semibold">Installed agents</h4>
          {!agents.length && <p>No agents installed.</p>}
          {agents.map((agent) => <div key={agent.id} className="flex items-center justify-between gap-2">
            <span>{agent.name} {agent.version ?? ''}</span>
            <button className={button} disabled={busy} onClick={() => { if (window.confirm('Remove ' + agent.name + '?')) void action(() => request('/registry/' + encodeURIComponent(agent.id), 'DELETE')); }}>Remove</button>
          </div>)}
        </div>
        <div className="space-y-2 rounded border p-3">
          <h4 className="font-semibold">Agent registry</h4>
          <button className={button} disabled={busy} onClick={() => { void action(async () => { const result = await request<{ agents: Catalog[] }>('/registry'); setCatalog(result.agents); }); }}>Load registry</button>
          <input className={input} placeholder="Search agents" aria-label="Search agents" value={search} onChange={(event) => setSearch(event.target.value)} />
          <label className="flex items-center gap-2"><input type="checkbox" checked={v2} onChange={(event) => setV2(event.target.checked)} /> Request ACP v2 preview</label>
          <div className="max-h-80 space-y-2 overflow-auto">
            {catalog.filter((entry) => (entry.name + ' ' + entry.description).toLowerCase().includes(search.toLowerCase())).map((entry) => <article key={entry.id} className="space-y-1 border-b pb-2">
              <p className="font-medium">{entry.name} · {entry.version}</p><p>{entry.description}</p>
              {entry.choices.map((choice) => <button key={choice.kind} className={button} disabled={busy} onClick={() => {
                if (!window.confirm('Trust and enable ' + entry.name + ' (' + choice.package + ')?')) return;
                void action(() => request('/registry/install', 'POST', { id: entry.id, version: entry.version, kind: choice.kind, confirmed: true, protocolVersion: v2 ? 2 : 1 }));
              }}>{agents.some((agent) => agent.id === entry.id) ? 'Update' : 'Install'} ({choice.kind})</button>)}
              {!entry.choices.length && <p>Manual installation required.</p>}
            </article>)}
          </div>
        </div>
        <div className="space-y-2 rounded border p-3">
          <h4 className="font-semibold">Add custom agent</h4>
          <p>Specify an installed executable, argument array, and optional protocolVersion or mcpServers. This configuration can execute server commands.</p>
          <textarea className={input} rows={6} aria-label="Custom agent configuration" value={custom} onChange={(event) => setCustom(event.target.value)} />
          <button className={button} disabled={busy} onClick={() => {
            if (!window.confirm('Trust this custom command to run on the server?')) return;
            void action(() => request('/agents/custom', 'POST', { agent: JSON.parse(custom), confirmed: true }));
          }}>Save custom agent</button>
        </div>
      </>}
    </>}
  </section>;
}

type NativeSettings = {
  supported: boolean;
  cliPath: string;
  mode: 'bridge' | 'agent';
  permissionMode: 'deny' | 'allow';
  requiresRestart: boolean;
};

function NativeAntigravitySettingsTab({ initial }: { initial: NativeSettings }) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [models, setModels] = useState<string[] | null>(null);
  const dirty = draft.cliPath !== saved.cliPath || draft.mode !== saved.mode || draft.permissionMode !== saved.permissionMode;
  async function save() {
    if (!window.confirm('Trust this Antigravity executable to run on the server?')) return;
    setBusy(true); setError(''); setModels(null);
    try {
      const next = await request<NativeSettings>('/native-antigravity', 'PUT', { cliPath: draft.cliPath, mode: draft.mode, permissionMode: draft.permissionMode, confirmed: true });
      setSaved(next); setDraft(next);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save settings'); }
    finally { setBusy(false); }
  }
  async function check() {
    setBusy(true); setError(''); setModels(null);
    try { setModels((await request<{ models: string[] }>('/native-antigravity/test', 'POST')).models); }
    catch (err) { setError(err instanceof Error ? err.message : 'Connection test failed'); }
    finally { setBusy(false); }
  }
  return <section className="space-y-4 text-sm">
    <h3 className="text-lg font-semibold">Antigravity ACP</h3>
    <p className="text-muted-foreground">Native Gajae SDK integration. Select an agy model in the regular Gajae model picker to use it in normal sessions.</p>
    <div className="space-y-3 rounded border p-3">
      <label className="block space-y-1"><span>Antigravity CLI executable</span><input className={input} value={draft.cliPath} disabled={busy} onChange={event => setDraft({ ...draft, cliPath: event.target.value })} /></label>
      <p className="text-muted-foreground">Use agy on PATH or an absolute path such as /data/bin/agy. Sign in using the Antigravity CLI on the server.</p>
      <label className="block space-y-1"><span>Execution mode</span><select className={input} value={draft.mode} disabled={busy} onChange={event => setDraft({ ...draft, mode: event.target.value === 'agent' ? 'agent' : 'bridge', permissionMode: 'deny' })}>
        <option value="bridge">Gajae bridge (recommended)</option><option value="agent">Antigravity agent</option>
      </select></label>
      <p className="text-muted-foreground">{draft.mode === 'bridge' ? 'Keeps Gajae tools, permissions and workflows.' : 'Uses Antigravity tools directly and does not support Gajae compaction or maintenance calls.'}</p>
      {draft.mode === 'agent' && <label className="block space-y-1"><span>Native agent permission policy</span><select className={input} value={draft.permissionMode} disabled={busy} onChange={event => setDraft({ ...draft, permissionMode: event.target.value === 'allow' ? 'allow' : 'deny' })}>
        <option value="deny">Deny permission requests</option><option value="allow">Automatically allow once (trusted agent)</option>
      </select></label>}
      <div className="flex flex-wrap gap-2"><button className={button} disabled={busy || !dirty} onClick={() => void save()}>Save settings</button>
        <button className={button} disabled={busy || dirty || saved.requiresRestart} onClick={() => void check()}>Test connection</button></div>
      {saved.requiresRestart && <p role="status">Settings saved. Restart the app after active sessions finish to apply them. No Docker environment changes are required.</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {models !== null && <div role="status">{models.length ? <><p>{models.length} Antigravity models available.</p><p className="break-words">{models.join(', ')}</p></> : <p>No Antigravity models discovered. Check CLI installation and sign-in.</p>}</div>}
    </div>
  </section>;
}

export default function AcpSettingsTab() {
  const [native, setNative] = useState<NativeSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    void request<NativeSettings>('/native-antigravity').then(value => { if (active && value.supported) setNative(value); }).catch(() => {}).finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, []);
  if (!loaded) return <p>Loading…</p>;
  return native ? <NativeAntigravitySettingsTab initial={native} /> : <LegacyAcpSettingsTab />;
}
