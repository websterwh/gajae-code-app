import { FileDiff, FilePlus, Folder, GitBranch, Gauge, GitCommitHorizontal, RefreshCw, type LucideIcon } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useSessionStatus } from '../../../contexts/SessionStatusContext';
import { useProjectGitSummary } from '../../workspace/hooks/useProjectGitSummary';
import { displayBranch, leafName, sessionWorktreeOf } from '../utils/environmentLabels';

export type AgentSidebarEnvironmentProps = {
  projectId?: string;
  /** Where the session runs: its worktree when it has one, else the project. */
  projectPath?: string;
  sessionId?: string;
  cliResumeCommand?: string;
  gitSummary?: ReturnType<typeof useProjectGitSummary>;
};

/**
 * The compact "where am I" block at the top of the Agent sidebar: the
 * working-tree change count, the directory the agent runs in, and the branch.
 *
 * Every value is read from a source the app already trusts: git through the
 * same summary hook the Workspace Status tab uses, the directory and the
 * resolved service tier from the runtime's status snapshot (the directory
 * falling back to the caller's execution path).
 *
 * The tier belongs here because it is the one run fact that changes what a
 * turn costs - on Anthropic `priority` is realized as `speed: "fast"` on
 * supported Opus models - and the app had no way to report it at all. It is
 * omitted, not defaulted, when the runtime omits the parameter.
 * Nothing is stored here and nothing is derived by guessing: a directory that
 * is not a repository says so, and a row whose fact is unknown is omitted
 * rather than filled with a zero or a default branch name.
 *
 * Staged and untracked counts split the same summary the Changes row totals.
 * The runtime's `/context` figure lives in the Usage block instead, which
 * carries the same number with its input/output/cache split.
 *
 * The rows are reports, not controls. The one action is the summary's
 * existing refresh, since a rail that stays open has no other way to notice
 * the agent changing files.
 */
export default function AgentSidebarEnvironment({ projectId, projectPath, sessionId, gitSummary, cliResumeCommand }: AgentSidebarEnvironmentProps) {
  const { t } = useTranslation();
  const status = useSessionStatus();
  const localGit = useProjectGitSummary(projectId, Boolean(projectId) && !gitSummary, sessionId, projectPath);
  const { state: git, refresh } = gitSummary ?? localGit;
  // A git action in the lane (pull, push, commit) changes the same working tree
  // this summary counts, so it re-reads rather than showing counts that were
  // true a moment before the command ran.
  useEffect(() => {
    if (gitSummary) return;
    const onChanged = () => { void refresh(); };
    window.addEventListener('gajae:git-changed', onChanged);
    return () => window.removeEventListener('gajae:git-changed', onChanged);
  }, [gitSummary, refresh]);

  const directory = projectPath ?? (status.sessionId === sessionId ? status.cwd : undefined);
  const worktree = directory ? sessionWorktreeOf(directory) : null;

  return (
    <section aria-labelledby="agent-sidebar-environment" className="px-1 py-2 text-xs">
      <div className="mb-1 flex items-center justify-between gap-2 px-2">
        <h3 id="agent-sidebar-environment" className="text-[10px] font-semibold tracking-wide text-muted-foreground/80 uppercase">
          {t('agentSidebar.environment.title')}
        </h3>
        {projectId && git.kind !== 'not-a-repository' && (
          <button
            type="button"
            onClick={() => { void refresh(); }}
            title={t('agentSidebar.environment.refresh')}
            aria-label={t('agentSidebar.environment.refresh')}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <RefreshCw className={`h-3 w-3 ${git.kind === 'loading' ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {git.kind === 'ready' && (
        // Every file the Changes tab would list: tracked changes (staged or
        // not; a path is counted once) plus untracked files.
        <Row icon={FileDiff} value={git.summary.changed + git.summary.untracked}>
          {t('agentSidebar.environment.changes')}
        </Row>
      )}
      {git.kind === 'ready' && git.summary.staged > 0 && (
        <Row icon={GitCommitHorizontal} value={git.summary.staged}>
          {t('agentSidebar.environment.staged')}
        </Row>
      )}
      {git.kind === 'ready' && git.summary.untracked > 0 && (
        <Row icon={FilePlus} value={git.summary.untracked}>
          {t('agentSidebar.environment.untracked')}
        </Row>
      )}
      {directory && (
        <Row icon={Folder} title={directory}>
          <span className="sr-only">{t('agentSidebar.environment.directory')}: </span>
          {worktree ? t('agentSidebar.environment.worktreeOf', { name: worktree.repository }) : leafName(directory)}
        </Row>
      )}
      {cliResumeCommand && <details className="mx-2 my-1 rounded-md border border-border/60 p-2">
        <summary className="cursor-pointer text-[11px] text-muted-foreground">Resume in terminal</summary>
        <code className="mt-2 block text-[11px] leading-relaxed break-all select-all">{cliResumeCommand}</code>
        <p className="mt-2 text-[11px] text-muted-foreground">In the container CLI, use /web-resume to find web conversations across workspaces, including worktrees.</p>
      </details>}
      {status.serviceTier && (
        <Row icon={Gauge} title={status.serviceTier}>
          <span className="sr-only">{t('agentSidebar.environment.serviceTier')}: </span>
          {status.serviceTier}
        </Row>
      )}
      {git.kind === 'ready' && git.summary.branch && (
        <Row icon={GitBranch} title={git.summary.branch}>
          <span className="sr-only">{t('agentSidebar.environment.branch')}: </span>
          {displayBranch(git.summary.branch)}
        </Row>
      )}
      {git.kind === 'unavailable' && (
        <p className="px-2 py-1.5 text-muted-foreground">{t('agentSidebar.environment.gitUnavailable')}</p>
      )}
    </section>
  );
}

function Row({ icon: Icon, title, value, children }: { icon: LucideIcon; title?: string; value?: number; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5" title={title}>
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-foreground">{children}</span>
      {value !== undefined && <span className="shrink-0 text-muted-foreground tabular-nums">{value}</span>}
    </div>
  );
}
