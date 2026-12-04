import path from 'node:path';

import type { ProjectListItem } from '../projects/index.js';

type AcpSummary = { id: string; projectId?: string; cwd: string; title?: string; agentId: string; touched: number; hidden?: boolean; isStarred?: boolean; busy?: boolean; startedAt?: number; permissions?: unknown[] };
let readSessions: ((owner: string) => Promise<AcpSummary[]>) | undefined;
let workspaceInfo: ((cwd: string) => { project_id: string; isArchived?: number | boolean } | null) | undefined;
export function setAcpSessionReader(reader: typeof readSessions, resolveWorkspace?: typeof workspaceInfo) { readSessions = reader; workspaceInfo = resolveWorkspace; }
export async function runningAcpSessions(owner: string) {
  const sessions = await readSessions?.(owner) ?? [];
  return sessions.filter(session => session.busy).map(session => ({ sessionId: 'acp:' + session.id, startedAt: session.startedAt ?? session.touched, canInterrupt: true, awaitingInput: Boolean(session.permissions?.length) }));
}
export async function archivedAcpSessions(owner: string) {
  const sessions = await readSessions?.(owner) ?? [];
  return sessions.filter(session => session.hidden || workspaceInfo?.(session.cwd)?.isArchived || (workspaceInfo && session.projectId && !workspaceInfo(session.cwd))).map(session => ({ sessionId: 'acp:' + session.id, provider: 'acp', projectId: null, projectPath: session.cwd, projectDisplayName: path.basename(session.cwd), sessionTitle: session.title || session.agentId, lastActivity: new Date(session.touched).toISOString(), isProjectArchived: Boolean(workspaceInfo?.(session.cwd)?.isArchived) }));
}

/** ACP history is private to its owner; never put it into the shared native index. */
export async function withAcpSessions(projects: ProjectListItem[], owner: string): Promise<ProjectListItem[]> {
  if (!readSessions || !owner) return projects;
  const result = projects.map(project => ({ ...project, sessions: [...project.sessions], sessionMeta: { ...project.sessionMeta } }));
  for (const session of await readSessions(owner)) {
    if (session.hidden) continue;
    const workspace = session.cwd.split('/.gjc-worktrees/')[0];
    if (workspaceInfo?.(workspace)?.isArchived || (workspaceInfo && session.projectId && !workspaceInfo(workspace))) continue;
    let project = result.find(item => item.fullPath === workspace || item.path === workspace);
    if (!project) {
      project = { projectId: 'acp-workspace:' + encodeURIComponent(workspace), path: workspace, fullPath: workspace, displayName: path.basename(workspace), origin: 'auto', isStarred: false, createdAt: null, sessions: [], sessionMeta: { total: 0, hasMore: false } };
      result.push(project);
    }
    project.sessions.push({ id: 'acp:' + session.id, provider: 'acp', summary: session.title || session.agentId, isStarred: Boolean(session.isStarred), messageCount: 0, lastActivity: new Date(session.touched).toISOString() });
    project.sessionMeta.total++;
    project.sessions.sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity));
  }
  return result;
}
