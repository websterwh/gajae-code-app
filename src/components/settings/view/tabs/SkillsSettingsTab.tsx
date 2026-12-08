import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '../../../../utils/api';
import SettingsCard from '../SettingsCard';
import SettingsSection from '../SettingsSection';
import SettingsToggle from '../SettingsToggle';

import McpScopeMenu, { type McpScopeTarget } from './McpScopeMenu';

type SkillScope = 'global' | 'project';
type SkillPageScope = SkillScope | 'all';

type Skill = {
  name: string;
  description: string;
  scope: SkillScope;
  command: string;
  enabled: boolean;
  path: string;
  updatedAt: string | null;
};

type RegistrySkill = { id: string; source: string; slug: string; name: string; installs: number };
type BundledSkill = { name: string; description: string };
type ProjectSummary = { projectId: string; path: string; displayName: string };
type ApiEnvelope<T> = { success?: boolean; data?: T; error?: { message?: string } };

const inputClass = 'w-full touch-manipulation rounded-lg border border-input bg-card p-2 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary';
const buttonClass = 'inline-flex items-center gap-1.5 rounded-lg border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50';
const primaryButtonClass = 'inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authenticatedFetch(path, init);
  const body = await response.json().catch(() => ({})) as ApiEnvelope<T>;
  if (!response.ok || body.success !== true || body.data === undefined) throw new Error(body.error?.message ?? `Request failed (${response.status}).`);
  return body.data as T;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'Request failed.');

const SKILL_TEMPLATE = `---
name: my-skill
description: What this skill does and when the agent should load it.
---

# My skill

Steps the agent follows when this skill applies.
`;

export default function SkillsSettingsTab() {
  const { t } = useTranslation('settings');
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [bundledSkills, setBundledSkills] = useState<BundledSkill[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const reloadId = useRef(0);
  const [error, setError] = useState('');
  const [scope, setScope] = useState<SkillPageScope>('global');
  const [projectPath, setProjectPath] = useState('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [registryQuery, setRegistryQuery] = useState('');
  const [registryResults, setRegistryResults] = useState<RegistrySkill[]>([]);
  const [registrySearched, setRegistrySearched] = useState(false);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryError, setRegistryError] = useState('');
  const [registryConfirm, setRegistryConfirm] = useState<string | null>(null);

  const [source, setSource] = useState<'text' | 'url'>('text');
  const [content, setContent] = useState(SKILL_TEMPLATE);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState('');

  const projectQuery = scope !== 'global' && projectPath ? `&projectPath=${encodeURIComponent(projectPath)}` : '';
  const listPath = `/api/skills?scope=${scope}${projectQuery}`;
  const projectReady = scope !== 'project' || Boolean(projectPath);
  const installScope: SkillScope = scope === 'project' || (scope === 'all' && Boolean(projectPath)) ? 'project' : 'global';
  const canInstall = projectReady && (source === 'text' ? Boolean(content.trim()) : Boolean(url.trim()));

  const reload = useCallback(async (): Promise<Skill[]> => {
    const id = ++reloadId.current;
    setLoading(true);
    setError('');
    setSkills([]);
    setBundledSkills([]);
    try {
      if (!projectReady) return [];
      const result = await request<{ skills: Skill[]; bundledSkills?: BundledSkill[] }>(listPath);
      if (!Array.isArray(result.skills)) throw new Error('Invalid skills response.');
      if (id !== reloadId.current) return [];
      setSkills(result.skills);
      setBundledSkills(result.bundledSkills ?? []);
      return result.skills;
    } catch (loadError) {
      if (id === reloadId.current) setError(messageOf(loadError));
      return [];
    } finally {
      if (id === reloadId.current) setLoading(false);
    }
  }, [listPath, projectReady]);

  useEffect(() => {
    void reload();
    return () => { reloadId.current += 1; };
  }, [reload]);

  useEffect(() => {
    if (projects.length > 0) return;
    setProjectsLoading(true);
    void request<{ projects: ProjectSummary[] }>('/api/projects?summary=1')
      .then((result) => setProjects(result.projects.filter((project) => Boolean(project.path?.trim()))))
      .catch(() => setProjects([]))
      .finally(() => setProjectsLoading(false));
  }, [projects.length]);

  const skillPath = (skill: Skill, suffix = ''): string => {
    const params = new URLSearchParams({ scope: skill.scope });
    if (skill.scope === 'project') params.set('projectPath', projectPath);
    return `/api/skills/${encodeURIComponent(skill.name)}${suffix}?${params.toString()}`;
  };

  const toggle = async (skill: Skill) => {
    const enabled = !skill.enabled;
    setSkills((current) => current.map((entry) => entry.name === skill.name && entry.scope === skill.scope ? { ...entry, enabled } : entry));
    try {
      await request(skillPath(skill), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled, scope: skill.scope, ...(skill.scope === 'project' ? { projectPath } : {}) }),
      });
    } catch (toggleError) {
      setSkills((current) => current.map((entry) => entry.name === skill.name && entry.scope === skill.scope ? { ...entry, enabled: skill.enabled } : entry));
      setError(`${t('mcp.toggleFailed')} ${messageOf(toggleError)}`);
    }
  };

  const remove = async (skill: Skill) => {
    setBusy(`remove:${skill.scope}:${skill.name}`);
    setError('');
    try {
      await request(skillPath(skill), { method: 'DELETE' });
      setConfirmRemove(null);
      await reload();
    } catch (removeError) {
      setError(`${t('mcp.removeFailed')} ${messageOf(removeError)}`);
    } finally {
      setBusy(null);
    }
  };

  const setSkillScopes = async (skill: Skill, targets: McpScopeTarget[]) => {
    if (targets.length === 0) return;
    setBusy(`scopes:${skill.name}`);
    setError('');
    try {
      await request(`/api/skills/${encodeURIComponent(skill.name)}/scopes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scope: skill.scope,
          ...(skill.scope === 'project' ? { projectPath } : {}),
          targets,
        }),
      });
      await reload();
    } catch (moveError) {
      setError(`${t('mcp.moveFailed')} ${messageOf(moveError)}`);
    } finally {
      setBusy(null);
    }
  };

  const targetsFor = (skill: Skill): McpScopeTarget[] => skills
    .filter((entry) => entry.name === skill.name)
    .map((entry) => (entry.scope === 'project'
      ? { scope: 'project' as const, projectPath }
      : { scope: 'global' as const }));

  const projectsFor = (skill: Skill): ProjectSummary[] => (
    skill.scope === 'project' && projectPath && !projects.some((project) => project.path === projectPath)
      ? [...projects, { projectId: `page:${projectPath}`, path: projectPath, displayName: projectPath.split('/').filter(Boolean).at(-1) ?? projectPath }]
      : projects
  );

  const install = async () => {
    if (!canInstall) return;
    setBusy('install');
    setError('');
    try {
      await request('/api/skills', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(source === 'url' ? { url: url.trim() } : { text: content }),
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(trigger.trim() ? { description: trigger.trim() } : {}),
          scope: installScope,
          ...(installScope === 'project' ? { projectPath } : {}),
        }),
      });
      setName('');
      setTrigger('');
      setUrl('');
      setContent(SKILL_TEMPLATE);
      setAddOpen(false);
      await reload();
    } catch (installError) {
      setError(`${t('mcp.installFailed')} ${messageOf(installError)}`);
    } finally {
      setBusy(null);
    }
  };

  const searchRegistry = async () => {
    if (registryLoading || registryQuery.trim().length < 2) return;
    setRegistryLoading(true);
    setRegistryError('');
    setRegistryConfirm(null);
    setRegistryResults([]);
    setRegistrySearched(false);
    try {
      const result = await request<{ skills: RegistrySkill[] }>(`/api/skills/registry/search?q=${encodeURIComponent(registryQuery.trim())}`);
      setRegistryResults(result.skills);
      setRegistrySearched(true);
    } catch (cause) { setRegistryError(messageOf(cause)); }
    finally { setRegistryLoading(false); }
  };

  const installRegistry = async (skill: RegistrySkill) => {
    if (!projectReady || busy !== null) return;
    setBusy(`registry:${skill.id}`);
    setRegistryError('');
    try {
      await request('/api/skills/registry/install', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: skill.id, scope: installScope, ...(installScope === 'project' ? { projectPath } : {}) }),
      });
      setRegistryConfirm(null);
      await reload();
    } catch (cause) { setRegistryError(messageOf(cause)); }
    finally { setBusy(null); }
  };

  const selectedProject = projects.find((project) => project.path === projectPath);
  const summary = useMemo(() => skills.length, [skills.length]);

  return (
    <div className="space-y-6">
      <SettingsSection title={t('skills.title')} description={t('skills.description')}>
        <SettingsCard>
          <div className="flex flex-wrap items-start gap-3 p-4">
            <label className="min-w-40 flex-1 text-xs font-medium text-muted-foreground">
              {t('mcp.scope')}
              <select
                aria-label={t('mcp.scope')}
                value={scope}
                disabled={busy !== null}
                onChange={(event) => {
                  const next = event.target.value;
                  setScope(next === 'project' || next === 'all' ? next : 'global');
                  if (next === 'global') setProjectPath('');
                }}
                className={`mt-1 ${inputClass}`}
              >
                <option value="global">{t('mcp.scopeGlobal')}</option>
                <option value="project">{t('mcp.scopeProject')}</option>
                <option value="all">{t('mcp.scopeAll')}</option>
              </select>
            </label>
            {scope !== 'global' && (
              <label className="min-w-48 flex-1 text-xs font-medium text-muted-foreground">
                {t('mcp.projectPath')}
                <select
                  aria-label={t('mcp.projectPath')}
                  className={`mt-1 ${inputClass}`}
                  value={projectPath}
                  disabled={projectsLoading || busy !== null}
                  onChange={(event) => setProjectPath(event.target.value)}
                >
                  <option value="">{t('mcp.selectProject')}</option>
                  {projects.map((project) => (
                    <option key={project.projectId} value={project.path}>{project.displayName}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {scope !== 'global' && (selectedProject || (!projectsLoading && projects.length === 0)) && (
            <p className="truncate px-4 pb-3 font-mono text-[11px] text-muted-foreground">
              {selectedProject ? selectedProject.path : `${t('mcp.noProjects')} ${t('mcp.noProjectsHint')}`}
            </p>
          )}
          {error && <p role="alert" className="border-t border-border px-4 py-3 text-xs text-destructive">{error}</p>}
          <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
            <p className="text-xs text-muted-foreground" role="status">{t('skills.installed')}: {summary}</p>
            <button type="button" className={buttonClass} onClick={() => void reload()} disabled={loading}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden />{t('mcp.refresh')}
            </button>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('skills.installed')}>
        <SettingsCard divided>
          {loading && <p role="status" className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t('skills.loading', { defaultValue: 'Loading skills…' })}</p>}
          {!loading && !projectReady && <p className="px-4 py-3 text-sm text-muted-foreground">{t('mcp.projectRequired')}</p>}
          {!loading && projectReady && !error && skills.length === 0 && (
            <p className="px-4 py-3 text-sm text-muted-foreground">{t('skills.installedEmpty')}</p>
          )}
          {skills.map((skill) => {
            const removeKey = `row:${skill.scope}:${skill.name}`;
            return (
              <div key={`${skill.scope}:${skill.name}`} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <SettingsToggle
                    checked={skill.enabled}
                    onChange={() => void toggle(skill)}
                    ariaLabel={`${skill.enabled ? t('mcp.enabled') : t('mcp.disabled')}: ${skill.name}`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                      <Sparkles className="h-4 w-4" aria-hidden />
                      <span className="truncate">{skill.name}</span>
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {skill.command}
                      </span>
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px] tracking-wide text-muted-foreground uppercase">
                        {t(skill.scope === 'project' ? 'mcp.scopeProject' : 'mcp.scopeGlobal')}
                      </span>
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">{skill.description || t('skills.noDescription')}</p>
                    <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{skill.path}</p>
                  </div>
                  <div className="flex w-full flex-wrap items-center gap-2">
                    <McpScopeMenu
                      name={skill.name}
                      ariaLabel={t('mcp.scope')}
                      selected={targetsFor(skill)}
                      projects={projectsFor(skill)}
                      globalLabel={t('mcp.scopeGlobal')}
                      projectLabel={t('mcp.scopeProject')}
                      disabled={busy !== null}
                      onChange={(targets) => void setSkillScopes(skill, targets)}
                    />
                    <div className="ml-auto flex items-center gap-2">
                      {confirmRemove === removeKey ? (
                        <button type="button" className={`${buttonClass} border-destructive text-destructive`}
                          disabled={busy === `remove:${skill.scope}:${skill.name}`} onClick={() => void remove(skill)}>
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />{t('mcp.confirmRemove')}
                        </button>
                      ) : (
                        <button type="button" className={buttonClass} onClick={() => setConfirmRemove(removeKey)}>
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />{t('mcp.remove')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </SettingsCard>
      </SettingsSection>

      {bundledSkills.length > 0 && (
        <SettingsSection title={t('skills.bundledTitle', { defaultValue: 'Built-in skills' })} description={t('skills.bundledDescription', { defaultValue: 'Included with GJC. Custom skills can override these; built-in files cannot be edited or removed here.' })}>
          <SettingsCard divided>
            {bundledSkills.map((skill) => (
              <div key={skill.name} className="p-4">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                  <Sparkles className="h-4 w-4" aria-hidden />
                  {skill.name}
                  <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">/skill:{skill.name}</span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">{skill.description}</p>
              </div>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}

      <SettingsSection title="skills.sh" description={t('skills.registryDescription', { defaultValue: 'Discover community skills and install their full packages into the selected scope.' })}>
        <SettingsCard divided>
          <form className="flex flex-wrap items-center gap-2 p-4" onSubmit={(event) => { event.preventDefault(); void searchRegistry(); }}>
            <input className={`min-w-0 flex-1 ${inputClass}`} aria-label={t('skills.registrySearch', { defaultValue: 'Search skills.sh' })} placeholder={t('skills.registrySearch', { defaultValue: 'Search skills.sh' })} value={registryQuery} maxLength={120} onChange={(event) => setRegistryQuery(event.target.value)} />
            <button type="submit" className={primaryButtonClass} disabled={registryLoading || registryQuery.trim().length < 2}>{registryLoading ? t('skills.loading', { defaultValue: 'Loading skills…' }) : t('skills.registrySearch', { defaultValue: 'Search skills.sh' })}</button>
          </form>
          <div className="px-4 py-2 text-xs text-muted-foreground">
            {t('skills.registryWarning', { defaultValue: 'Third-party skills can instruct agents to run code. Review the source before installing.' })}{' '}
            <a className="underline" href="https://skills.sh" target="_blank" rel="noreferrer">skills.sh</a>
          </div>
          {registryError && <p role="alert" className="px-4 py-2 text-xs text-destructive">{registryError}</p>}
          {registrySearched && registryResults.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">{t('skills.registryEmpty', { defaultValue: 'No matching skills.' })}</p>}
          {registryResults.map((skill) => {
            const installed = skills.some(entry => entry.name === skill.slug && entry.scope === installScope);
            return (
              <div key={skill.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <a href={`https://skills.sh/${skill.id.split('/').map(encodeURIComponent).join('/')}`} target="_blank" rel="noreferrer" className="text-sm font-medium text-foreground hover:underline">{skill.name}</a>
                  <p className="text-xs text-muted-foreground">{skill.source} · {skill.installs.toLocaleString()} {t('skills.registryInstalls', { defaultValue: 'installs' })}</p>
                  {registryConfirm === skill.id && <p className="mt-1 text-xs text-muted-foreground">{t('skills.registryConfirm', { defaultValue: 'Install this third-party package into the selected scope?' })} {t(installScope === 'project' ? 'mcp.scopeProject' : 'mcp.scopeGlobal')}</p>}
                </div>
                {registryConfirm === skill.id && <button type="button" className={buttonClass} disabled={busy !== null} onClick={() => setRegistryConfirm(null)}>{t('mcp.cancel')}</button>}
                <button type="button" className={primaryButtonClass} disabled={installed || !projectReady || busy !== null} onClick={() => registryConfirm === skill.id ? void installRegistry(skill) : setRegistryConfirm(skill.id)}>
                  {installed ? t('skills.installed') : busy === `registry:${skill.id}` ? t('mcp.installing') : registryConfirm === skill.id ? t('skills.registryConfirmInstall', { defaultValue: 'Confirm install' }) : t('mcp.install')}
                </button>
              </div>
            );
          })}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('skills.addTitle')}>
        <SettingsCard className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4">
            <p className="min-w-0 flex-[1_1_16rem] text-sm leading-relaxed text-muted-foreground">{t('skills.addDescription')}</p>
            <button type="button" className={`${addOpen ? buttonClass : primaryButtonClass} shrink-0 justify-center px-4 py-2 text-sm whitespace-nowrap`}
              aria-expanded={addOpen} disabled={busy === 'install'} onClick={() => setAddOpen((open) => !open)}>
              {!addOpen && <Plus className="h-3.5 w-3.5" aria-hidden />}
              {addOpen ? t('mcp.cancel') : t('skills.addTitle')}
            </button>
          </div>
          {addOpen && <div className="grid min-w-0 gap-4 border-t border-border p-4">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('skills.source')}>
              <button type="button" className={source === 'text' ? primaryButtonClass : buttonClass}
                aria-pressed={source === 'text'} onClick={() => setSource('text')}>
                {t('skills.sourceText')}
              </button>
              <button type="button" className={source === 'url' ? primaryButtonClass : buttonClass}
                aria-pressed={source === 'url'} onClick={() => setSource('url')}>
                {t('skills.sourceUrl')}
              </button>
            </div>

            {source === 'text' ? (
              <label className="min-w-0 text-sm font-medium text-muted-foreground">
                {t('skills.content')}
                <textarea
                  className={`mt-2 ${inputClass} min-h-48 resize-y font-mono leading-relaxed`}
                  rows={10}
                  spellCheck={false}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                />
              </label>
            ) : (
              <label className="min-w-0 text-sm font-medium text-muted-foreground">
                {t('mcp.url')}
                <input
                  className={`mt-2 ${inputClass}`}
                  value={url}
                  placeholder={t('skills.urlPlaceholder')}
                  onChange={(event) => setUrl(event.target.value)}
                />
              </label>
            )}

            <div className="flex flex-wrap gap-4">
              <label className="min-w-0 flex-[1_1_14rem] text-sm font-medium text-muted-foreground">
                {t('mcp.name')}
                <input className={`mt-2 ${inputClass}`} value={name} placeholder="my-skill"
                  onChange={(event) => setName(event.target.value)} />
                <span className="mt-1.5 block text-xs leading-relaxed font-normal">{t('skills.commandHint')}</span>
              </label>
              <label className="min-w-0 flex-[1_1_14rem] text-sm font-medium text-muted-foreground">
                {t('skills.trigger')}
                <input className={`mt-2 ${inputClass}`} value={trigger} placeholder={t('skills.triggerPlaceholder')}
                  onChange={(event) => setTrigger(event.target.value)} />
                <span className="mt-1.5 block text-xs leading-relaxed font-normal">{t('skills.triggerHint')}</span>
              </label>
            </div>

            {!projectReady && (
              <p className="text-xs text-muted-foreground">{t('mcp.projectRequired')}</p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <p className="flex min-w-0 flex-[1_1_14rem] items-start gap-2 text-xs leading-relaxed text-muted-foreground">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{t('skills.installedHint')}
              </p>
              <button type="button" className={`${primaryButtonClass} shrink-0 justify-center px-4 py-2 text-sm whitespace-nowrap`} disabled={!canInstall || busy === 'install'}
                onClick={() => void install()}>
                {busy === 'install'
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  : <Plus className="h-3.5 w-3.5" aria-hidden />}
                {busy === 'install' ? t('mcp.installing') : t('mcp.install')}
              </button>
            </div>
          </div>}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
