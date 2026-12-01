import { Fragment } from 'react';
import type { TFunction } from 'i18next';

import type { LoadingProgress, Project, ProjectSession, LLMProvider } from '../../../types/app';
import type { SessionActivityMap } from '../../../hooks/useSessionProtection';
import type { SessionStatusResolver } from '../hooks/useSessionStatusResolver';
import type { SessionWithProvider } from '../types/types';

import SidebarProjectItem from './SidebarProjectItem';
import SidebarProjectsState from './SidebarProjectsState';

export type SidebarProjectListProps = {
  projects: Project[];
  filteredProjects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  /** The open conversation is highlighted in Work instead, so its tree row stays plain. */
  selectionShownInWork?: boolean;
  isLoading: boolean;
  isMobile: boolean;
  loadingProgress: LoadingProgress | null;
  expandedProjects: Set<string>;
  editingProject: string | null;
  editingName: string;
  initialSessionsLoaded: Set<string>;
  currentTime: Date;
  editingSession: string | null;
  editingSessionName: string;
  archivingProjects: Set<string>;
  getProjectSessions: (project: Project) => SessionWithProvider[];
  onLoadMoreSessions: (projectId: string) => void;
  loadingMoreProjects: Set<string>;
  activeSessions: SessionActivityMap;
  getSessionStatus: SessionStatusResolver;
  forceExpanded?: boolean;
  showSessions?: boolean;
  isProjectStarred: (projectName: string) => boolean;
  onEditingNameChange: (value: string) => void;
  onToggleProject: (projectName: string) => void;
  onProjectSelect: (project: Project | null) => void;
  onToggleStarProject: (projectName: string) => void;
  onStartEditingProject: (project: Project) => void;
  onCancelEditingProject: () => void;
  onSaveProjectName: (projectName: string) => void;
  onArchiveProject: (project: Project) => void;
  onDeleteProject: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onDeleteSession: (
    projectName: string,
    sessionId: string,
    sessionTitle: string,
    provider: LLMProvider,
  ) => void;
  onNewSession: (project: Project) => void;
  /** The empty state's one action; the shell passes the same handler the filter row's "+" uses. */
  onCreateProject?: () => void;
  onEditingSessionNameChange: (value: string) => void;
  onStartEditingSession: (sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onToggleSessionStar?: (sessionId: string) => void;
  onArchiveSession?: (sessionId: string) => void;
  onRegenerateTitle?: (sessionId: string) => void;
  onExportSession?: (sessionId: string) => void;
  onCopyDebugInfo?: (sessionId: string) => void;
  t: TFunction;
};

export default function SidebarProjectList({
  projects,
  filteredProjects,
  selectedProject,
  selectedSession,
  selectionShownInWork = false,
  isLoading,
  isMobile,
  loadingProgress,
  expandedProjects,
  editingProject,
  editingName,
  initialSessionsLoaded,
  currentTime,
  editingSession,
  editingSessionName,
  archivingProjects,
  getProjectSessions,
  onLoadMoreSessions,
  loadingMoreProjects,
  activeSessions,
  getSessionStatus,
  forceExpanded = false,
  showSessions = true,
  isProjectStarred,
  onEditingNameChange,
  onToggleProject,
  onProjectSelect,
  onToggleStarProject,
  onStartEditingProject,
  onCancelEditingProject,
  onSaveProjectName,
  onArchiveProject,
  onDeleteProject,
  onSessionSelect,
  onDeleteSession,
  onNewSession,
  onCreateProject,
  onEditingSessionNameChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onToggleSessionStar,
  onArchiveSession,
  onRegenerateTitle,
  onExportSession,
  onCopyDebugInfo,
  t,
}: SidebarProjectListProps) {
  const state = (
    <SidebarProjectsState
      isLoading={isLoading}
      loadingProgress={loadingProgress}
      projectsCount={projects.length}
      filteredProjectsCount={filteredProjects.length}
      onCreateProject={onCreateProject}
      t={t}
    />
  );

  const showProjects = !isLoading && projects.length > 0 && filteredProjects.length > 0;
  // sortProjects keeps starred workspaces on top, so the first row decides
  // whether a Pinned group exists at all. No pinned rows, no header.
  const hasPinnedGroup = showProjects && isProjectStarred(filteredProjects[0].projectId);

  return (
    <div className="pb-safe-area-inset-bottom md:space-y-1">
      {!showProjects ? (
        state
      ) : (
        <>
          {hasPinnedGroup ? (
            <div className="px-2 pt-1 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t('projects.pinned')}
            </div>
          ) : null}
          {filteredProjects.map((project, index) => {
            // React key + per-project state lookups all use the DB `projectId`
            // so they remain stable across renames and session changes.
            // Pinned workspaces hold the top of the list; a hairline where they
            // stop makes the group read as pinned rather than as an accident of
            // sort order.
            const pinned = isProjectStarred(project.projectId);
            const previous = index > 0 ? filteredProjects[index - 1] : undefined;
            const startsUnpinned = !pinned && previous !== undefined && isProjectStarred(previous.projectId);
            return (
            <Fragment key={project.projectId}>
            {startsUnpinned ? (
              <div role="separator" aria-hidden className="my-1.5 px-2">
                <div className="h-0.5 w-full rounded-full bg-border" />
              </div>
            ) : null}
            <SidebarProjectItem
              key={project.projectId}
              project={project}
              selectedProject={selectedProject}
              selectedSession={selectedSession}
              selectionShownInWork={selectionShownInWork}
              isExpanded={forceExpanded || expandedProjects.has(project.projectId)}
              isMobile={isMobile}
              showSessions={showSessions}
              isArchiving={archivingProjects.has(project.projectId)}
              isStarred={isProjectStarred(project.projectId)}
              editingProject={editingProject}
              editingName={editingName}
              sessions={getProjectSessions(project)}
              initialSessionsLoaded={initialSessionsLoaded.has(project.projectId)}
              isLoadingMoreSessions={loadingMoreProjects.has(project.projectId)}
              currentTime={currentTime}
              editingSession={editingSession}
              editingSessionName={editingSessionName}
              onEditingNameChange={onEditingNameChange}
              onToggleProject={onToggleProject}
              onProjectSelect={onProjectSelect}
              onToggleStarProject={onToggleStarProject}
              onStartEditingProject={onStartEditingProject}
              onCancelEditingProject={onCancelEditingProject}
              onSaveProjectName={onSaveProjectName}
              onArchiveProject={onArchiveProject}
              onDeleteProject={onDeleteProject}
              onSessionSelect={onSessionSelect}
              onDeleteSession={onDeleteSession}
              onLoadMoreSessions={onLoadMoreSessions}
              activeSessions={activeSessions}
              getSessionStatus={getSessionStatus}
              onNewSession={onNewSession}
              onEditingSessionNameChange={onEditingSessionNameChange}
              onStartEditingSession={onStartEditingSession}
              onCancelEditingSession={onCancelEditingSession}
              onSaveEditingSession={onSaveEditingSession}
              onToggleSessionStar={onToggleSessionStar}
              onArchiveSession={onArchiveSession}
              onRegenerateTitle={onRegenerateTitle}
              onExportSession={onExportSession}
              onCopyDebugInfo={onCopyDebugInfo}
              t={t}
            />
            </Fragment>
            );
          })}
        </>
      )}
    </div>
  );
}
