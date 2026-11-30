import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { useAppShellStore } from '../stores/useAppShellStore';
import type { Project } from '../types/app';
import { api } from '../utils/api';

import { PROJECTS_QUERY_KEY } from './useProjectsQuery';

export function useRenameSession() {
  const client = useQueryClient();
  return useCallback(async (sessionId: string, summary: string) => {
    const name = summary.trim();
    if (!name || name.length > 500) throw new Error('Enter a title between 1 and 500 characters.');
    const response = await api.renameSession(sessionId, name);
    if (!response.ok) throw new Error(`Rename failed (${response.status}).`);
    const updateProject = (project: Project): Project => {
      if (!project.sessions?.some((session) => session.id === sessionId)) return project;
      return { ...project, sessions: project.sessions.map((session) => session.id === sessionId ? { ...session, summary: name } : session) };
    };
    // Refreshing only the first page otherwise leaves an older loaded row stale.
    await client.cancelQueries({ queryKey: PROJECTS_QUERY_KEY });
    client.setQueryData<Project[]>(PROJECTS_QUERY_KEY, (cached) => cached?.map(updateProject));
    const shell = useAppShellStore.getState();
    shell.setSelectedSession((session) => session?.id === sessionId ? { ...session, summary: name } : session);
    shell.setSelectedProject((project) => project ? updateProject(project) : project);
    void client.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY });
  }, [client]);
}
