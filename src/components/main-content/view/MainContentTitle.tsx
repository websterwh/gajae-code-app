import { useState } from 'react';
import { Check, Pencil, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SessionProviderLogo from '../../llm-logo-provider/SessionProviderLogo';
import { useQuickChatStore } from '../../../stores/useQuickChatStore';
import { useRenameSession } from '../../../hooks/useRenameSession';
import { showErrorToast } from '../../../stores/useToastStore';
import type { Project, ProjectSession } from '../../../types/app';

type MainContentTitleProps = {
  selectedProject: Project;
  selectedSession: ProjectSession | null;
};

function getSessionTitle(session: ProjectSession): string {
  if (session.__provider === 'cursor') {
    return (session.summary as string) || (session.name as string) || 'Untitled Session';
  }

  return (session.summary as string) || 'New Session';
}

export default function MainContentTitle({
  selectedProject,
  selectedSession,
}: MainContentTitleProps) {
  const { t } = useTranslation();
  const rename = useRenameSession();
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const currentEdit = editing?.id === selectedSession?.id ? editing : null;
  const save = async () => {
    if (!currentEdit || saving || !currentEdit.name.trim()) return;
    setSaving(true);
    try { await rename(currentEdit.id, currentEdit.name); setEditing(null); }
    catch { showErrorToast(t('sidebar:messages.renameSessionError', { defaultValue: 'Could not rename session.' })); }
    finally { setSaving(false); }
  };
  const quickChat = useQuickChatStore((state) => state.quickChat);
  // A quick chat runs in its own disposable folder; naming the workspace it
  // was launched from - or that folder itself - would misstate where it runs.
  const disposable = Boolean(quickChat
    && (quickChat.sessionId
      ? quickChat.sessionId === selectedSession?.id
      : quickChat.projectId === selectedProject.projectId));

  return (
    <div className="scrollbar-hide flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
      {selectedSession && (
        <div className="flex h-5 w-5 shrink-0 items-center justify-center">
          <SessionProviderLogo provider={selectedSession.__provider} className="h-4 w-4" />
        </div>
      )}

      <div className="min-w-0 flex-1">
        {selectedSession ? (
          <div className="min-w-0">
            {currentEdit ? (
              <form className="flex min-w-0 items-center gap-1" onSubmit={(event) => { event.preventDefault(); void save(); }}>
                <input autoFocus aria-label={t('sidebar:sessions.renameSession', { defaultValue: 'Rename session' })} maxLength={500} value={currentEdit.name} disabled={saving} onChange={(event) => setEditing({ ...currentEdit, name: event.target.value })} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setEditing(null); } }} className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-sm" />
                <button type="submit" aria-label={t('sidebar:tooltips.save', { defaultValue: 'Save' })} disabled={saving || !currentEdit.name.trim()}><Check className="size-4" /></button>
                <button type="button" aria-label={t('sidebar:tooltips.cancel', { defaultValue: 'Cancel' })} onClick={() => setEditing(null)}><X className="size-4" /></button>
              </form>
            ) : (
              <h2 className="min-w-0 text-sm leading-tight font-semibold text-foreground">
                <button type="button" title={t('sidebar:sessions.renameSession', { defaultValue: 'Rename session' })} onClick={() => setEditing({ id: selectedSession.id, name: getSessionTitle(selectedSession) })} className="group flex max-w-full items-center gap-1 text-left hover:text-primary">
                  <span className="truncate">{getSessionTitle(selectedSession)}</span><Pencil className="size-3 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
                </button>
              </h2>
            )}
            {!disposable && <div className="truncate text-[11px] leading-tight text-muted-foreground">{selectedProject.displayName}</div>}
          </div>
        ) : (
          <div className="min-w-0">
            <h2 className="text-base leading-tight font-semibold text-foreground">{t('mainContent.newSession')}</h2>
            {!disposable && <div className="truncate text-xs leading-tight text-muted-foreground">{selectedProject.displayName}</div>}
          </div>
        )}
      </div>
    </div>
  );
}
