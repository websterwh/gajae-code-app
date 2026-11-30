import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../../../utils/api';

export type GitSummary = {
  branch: string | null;
  hasCommits: boolean;
  hasRemotes?: boolean;
  /** A session's checkout was unavailable; the displayed summary is the project fallback. */
  projectFallback?: boolean;
  /** The project directory itself is the repository root, and it has a commit. */
  worktreeEligible: boolean;
  changed: number;
  staged: number;
  untracked: number;
};

export type GitSummaryState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; summary: GitSummary }
  | { kind: 'not-a-repository' }
  | { kind: 'unavailable' };

const count = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

function readSummary(body: Record<string, unknown>): GitSummary {
  const branch = typeof body.branch === 'string' && body.branch.trim() ? body.branch.trim() : null;
  return {
    branch,
    hasCommits: body.hasCommits !== false,
    ...(typeof body.hasRemotes === 'boolean' ? { hasRemotes: body.hasRemotes } : {}),
    worktreeEligible: body.worktreeEligible === true,
    // Deleted files are changes too; the panel reports one working-tree number
    // rather than the per-file breakdown a manual git UI would show.
    changed: count(body.modified) + count(body.added) + count(body.deleted),
    staged: count(body.staged),
    untracked: count(body.untracked),
  };
}

/**
 * Reads the project's branch and working-tree counts.
 *
 * Fetches only while `enabled` (the Status tab being visible), because a panel
 * on another tab has no reason to shell out to git. There is no polling: the
 * summary refreshes when the project changes, when the tab is opened, and when
 * the user asks.
 */
export function useProjectGitSummary(projectId: string | undefined, enabled: boolean, sessionId?: string, executionCwd?: string) {
  const [state, setState] = useState<GitSummaryState>({ kind: 'idle' });
  const requestRef = useRef(0);

  const load = useCallback(async (keepReady = false) => {
    if (!projectId) {
      setState({ kind: 'idle' });
      return;
    }

    const requestId = ++requestRef.current;
    const publish = (next: GitSummaryState) => {
      if (requestId === requestRef.current) {
        setState(next);
      }
    };

    if (!keepReady) publish({ kind: 'loading' });
    try {
      let projectFallback = false;
      let response = await api.gitStatus(projectId, sessionId);
      let body = await response.json() as Record<string, unknown>;
      // The server refuses to read a session's checkout when it cannot place
      // that session in this project - an orphan whose project was removed, or
      // a managed worktree that is gone. The project's own working tree is
      // still readable, so ask for it plainly instead of reporting that git
      // could not be read at all.
      if (!response.ok && sessionId && (body.code === 'SESSION_PROJECT_MISMATCH' || body.code === 'SESSION_WORKTREE_UNAVAILABLE')) {
        projectFallback = true;
        response = await api.gitStatus(projectId);
        body = await response.json() as Record<string, unknown>;
      }
      if (response.ok && body.isRepository === false) {
        publish({ kind: 'not-a-repository' });
        return;
      }
      if (!response.ok || typeof body.error === 'string') {
        // The endpoint answers 200 with an error string for a directory that is
        // simply not a repository, which is a normal state, not a failure.
        publish(typeof body.error === 'string' && /not a git repository/i.test(body.error) ? { kind: 'not-a-repository' } : { kind: 'unavailable' });
        return;
      }
      publish({ kind: 'ready', summary: { ...readSummary(body), ...(projectFallback ? { projectFallback: true } : {}) } });
    } catch {
      publish({ kind: 'unavailable' });
    }
  }, [projectId, sessionId]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void load();
  }, [enabled, load, executionCwd]);

  const refresh = useCallback(() => load(true), [load]);
  return { state, refresh };
}
