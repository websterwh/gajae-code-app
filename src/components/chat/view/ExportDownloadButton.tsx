import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Loader2 } from 'lucide-react';

import { authenticatedFetch } from '../../../utils/api';
import { downloadBlob } from '../../../utils/download';

const fileNameOf = (value: string): string => value.split(/[\\/]/u).pop() || 'export.html';

/**
 * Saves a project file the app can read. The download route is authenticated,
 * so a plain link cannot carry the header: the bytes come through
 * `authenticatedFetch` and are handed to the browser as a blob.
 */
export async function downloadProjectFile(options: {
  projectId: string;
  path: string;
  sessionId?: string;
}): Promise<void> {
  const params = new URLSearchParams({ path: options.path });
  if (options.sessionId) params.set('sessionId', options.sessionId);
  const response = await authenticatedFetch(
    `/api/projects/${encodeURIComponent(options.projectId)}/files/content?${params.toString()}`,
  );
  if (!response.ok) throw new Error(`Download failed (${response.status}).`);

  await downloadBlob(await response.blob(), fileNameOf(options.path));
}

type ExportDownloadButtonProps = {
  /** Absolute path of the file a local command wrote, inside the project. */
  path: string;
  projectId: string;
  sessionId?: string;
};

/**
 * `/export` writes an HTML file into the project the CLI ran in. Until now the
 * only way to get it was to reach into that directory; this button hands the
 * browser the bytes the project-file route already protects.
 */
export default function ExportDownloadButton({ path, projectId, sessionId }: ExportDownloadButtonProps) {
  const { t } = useTranslation('chat');
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');

  const download = async () => {
    setState('busy');
    try {
      await downloadProjectFile({ projectId, path, sessionId });
      setState('idle');
    } catch {
      setState('failed');
    }
  };

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => void download()}
        disabled={state === 'busy'}
        title={path}
        className="inline-flex items-center gap-1.5 rounded-md border border-border/60 px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
      >
        {state === 'busy'
          ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          : <Download className="h-3 w-3" aria-hidden />}
        {state === 'busy' ? t('export.downloading') : t('export.download')}
      </button>
      {state === 'failed' ? <span className="text-[11px] text-destructive">{t('export.failed')}</span> : null}
    </div>
  );
}
