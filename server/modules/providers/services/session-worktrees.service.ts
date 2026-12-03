import { randomUUID } from 'node:crypto';

import { getConnection, sessionsDb, sessionWorktreesDb, type SessionWorktreeRow } from '@/modules/database/index.js';
import { resolveSessionProjectPath } from '@/modules/providers/services/session-project-path.service.js';
import { AppError } from '@/shared/utils.js';

import type { SessionLocation } from '../../../../shared/session-worktree-protocol.js';

type Services = {
  validateRepository(root: string): Promise<void>;
  readLocation(sessionId: string): SessionLocation;
  resolveWorkspace(projectId: string, sessionId: string): Promise<string>;
  release(row: SessionWorktreeRow, options?: { discardWorktree?: boolean }): Promise<{ released: boolean; branchRetained: boolean }>;
};
let services: Services | undefined;
export function configureSessionWorktrees(value: Services): void { services = value; }
function requireServices(): Services {
  if (!services) throw new AppError('Session worktrees are unavailable.', { code: 'SESSION_WORKTREES_UNAVAILABLE', statusCode: 503 });
  return services;
}
export function readSessionLocation(sessionId: string): SessionLocation {
  const location = requireServices().readLocation(sessionId);
  const row = sessionsDb.getSessionById(sessionId);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  return row?.provider === 'gjc' && row.provider_session_id && location.cwd
    ? { ...location, cliResumeCommand: `cd -- ${quote(location.cwd)} && gjc --resume ${quote(row.provider_session_id)}` } : location;
}
/** Transcript reads stay available even when a checkout has been removed. */
export function sessionTranscriptWorkspace(sessionId: string, projectPath: string): string {
  const binding = sessionWorktreesDb.get(sessionId);
  if (!binding) return projectPath;
  if (binding.repository_root !== projectPath || !binding.worktree_path) throw new AppError('Session execution directory is unavailable.', { code: 'SESSION_WORKTREE_UNAVAILABLE', statusCode: 409 });
  return binding.worktree_path;
}
/**
 * Tears down a worktree session's checkout before its row goes. A session in
 * the project checkout has nothing to release. Refusals (running, dirty) are
 * AppErrors the route surfaces; the session row is untouched in that case.
 */
export async function releaseWorktreeSession(sessionId: string, options: { discardWorktree?: boolean } = {}): Promise<{ released: boolean; branchRetained: boolean } | null> {
  const binding = sessionWorktreesDb.get(sessionId);
  if (!binding) return null;
  return requireServices().release(binding, options);
}
export function resolveSessionCommandWorkspace(projectId: string | undefined, sessionId: string): Promise<string> {
  if (!projectId) throw new AppError('projectId is required for a session workspace.', { code: 'PROJECT_ID_REQUIRED', statusCode: 400 });
  return requireServices().resolveWorkspace(projectId, sessionId);
}

export async function createWorktreeSession(projectPath: string) {
  const canonical = await resolveSessionProjectPath(projectPath);
  const { isChatWorkspace } = await import('./chat-workspace.service.js');
  if (isChatWorkspace(canonical)) throw new AppError('Chat conversations cannot create code worktrees.', { code: 'CHAT_MODE_WORKTREE_DISABLED', statusCode: 400 });
  await requireServices().validateRepository(canonical);
  const sessionId = randomUUID();
  const jobId = `job-session-${sessionId}`;
  getConnection().transaction(() => {
    sessionsDb.createAppSession(sessionId, 'gjc', canonical);
    sessionWorktreesDb.create(sessionId, jobId, canonical);
  })();
  return { sessionId, provider: 'gjc' as const, projectPath: canonical, executionMode: 'worktree' as const };
}
