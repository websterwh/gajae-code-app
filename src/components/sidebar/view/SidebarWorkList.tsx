import { useEffect, useRef } from 'react';

import { collectSessionRows, collectWorkRows, type WorkRow } from '../utils/workList';

import SidebarProjectsState from './SidebarProjectsState';
import SidebarSessionItem from './SidebarSessionItem';
import type { SidebarProjectListProps } from './SidebarProjectList';

type SidebarWorkListProps = {
  readonly projectListProps: SidebarProjectListProps;
  readonly allSessions?: boolean;
  readonly showWorkRow?: (row: WorkRow) => boolean;
};

export default function SidebarWorkList({ projectListProps, allSessions = false, showWorkRow }: SidebarWorkListProps) {
  const {
    projects,
    filteredProjects,
    selectedSession,
    isLoading,
    isMobile,
    loadingProgress,
    currentTime,
    editingSession,
    editingSessionName,
    getProjectSessions,
    onLoadMoreSessions,
    loadingMoreProjects,
    activeSessions,
    getSessionStatus,
    onProjectSelect,
    onSessionSelect,
    onDeleteSession,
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
  } = projectListProps;

  const rows = (allSessions ? collectSessionRows : collectWorkRows)({ filteredProjects, getProjectSessions, getSessionStatus });
  const sessionRows = showWorkRow ? rows.filter(showWorkRow) : rows;
  // Active is a status list, not a browse: a running conversation left behind
  // a "Show more" button is exactly what this section exists to surface, so it
  // pulls every remaining page of the projects it draws from on its own. The
  // workspace trees keep their own paging.
  const pendingPages = filteredProjects
    .filter((project) => project.sessionMeta?.hasMore && !loadingMoreProjects.has(project.projectId))
    .map((project) => project.projectId);
  const pendingKey = pendingPages.join(',');
  const requestedKey = useRef<string | null>(null);
  useEffect(() => {
    if (allSessions) return;
    if (!pendingKey) {
      requestedKey.current = null;
      return;
    }
    if (requestedKey.current === pendingKey) return;
    requestedKey.current = pendingKey;
    for (const projectId of pendingKey.split(',')) onLoadMoreSessions(projectId);
  }, [allSessions, onLoadMoreSessions, pendingKey]);

  if (isLoading || projects.length === 0) {
    return (
      <SidebarProjectsState
        isLoading={isLoading}
        loadingProgress={loadingProgress}
        projectsCount={projects.length}
        filteredProjectsCount={filteredProjects.length}
        t={t}
      />
    );
  }

  // The host does not render the section without rows; nothing to say here.
  if (sessionRows.length === 0 && !allSessions) return null;

  return (
    <div className="space-y-0.5 pb-1">
      {allSessions && sessionRows.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">{t('sessions.noSessions')}</p>}
      {sessionRows.map(({ project, session, status }) => (
        <SidebarSessionItem
          key={`${project.projectId}:${session.id}`}
          project={project}
          session={session}
          selectedSession={selectedSession}
          isProcessing={activeSessions.has(session.id)}
          status={status}
          isMobile={isMobile}
          projectLabel={project.displayName}
          currentTime={currentTime}
          editingSession={editingSession}
          editingSessionName={editingSessionName}
          onEditingSessionNameChange={onEditingSessionNameChange}
          onStartEditingSession={onStartEditingSession}
          onCancelEditingSession={onCancelEditingSession}
          onSaveEditingSession={onSaveEditingSession}
          onToggleSessionStar={onToggleSessionStar}
          onArchiveSession={onArchiveSession}
          onRegenerateTitle={onRegenerateTitle}
          onExportSession={onExportSession}
          onCopyDebugInfo={onCopyDebugInfo}
          onProjectSelect={onProjectSelect}
          onSessionSelect={onSessionSelect}
          onDeleteSession={onDeleteSession}
          t={t}
        />
      ))}
      {allSessions && pendingPages.length > 0 && <button type="button" className="w-full rounded-md p-2 text-xs text-muted-foreground hover:bg-accent" onClick={() => pendingPages.forEach(onLoadMoreSessions)}>{t('sessions.showMore')}</button>}
    </div>
  );
}
