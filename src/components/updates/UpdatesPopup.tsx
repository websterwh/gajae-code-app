import { AlertTriangle, ArrowUpCircle, CheckCircle2, Loader2, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Dialog, DialogContent, DialogTitle } from '../../shared/view/ui/Dialog';
import { authenticatedFetch } from '../../utils/api';

type UpdateCandidate = {
  key: string;
  kind: 'package' | 'gjc';
  manager?: string;
  name: string;
  label: string;
  currentVersion: string | null;
  latestVersion: string;
};

type UpdateJobItem = UpdateCandidate & {
  status: 'pending' | 'running' | 'updated' | 'failed';
  updatedVersion: string | null;
  error?: string;
};

type UpdateJob = {
  id: string;
  status: 'idle' | 'running' | 'done' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  items: UpdateJobItem[];
  restartRequired: boolean;
};

type UpdatesOverview = {
  check: { checkedAt: string; candidates: UpdateCandidate[]; warnings: string[]; busy?: boolean };
  job: UpdateJob;
  restartAvailable: boolean;
};

type ApiEnvelope<T> = { success?: boolean; data?: T; error?: { message?: string } };

const CHECK_INTERVAL_MS = 5 * 60_000;
const JOB_POLL_MS = 1_000;
const RESTART_WAIT_ATTEMPTS = 60;

// The web UI's own orange is the primary token, so Update is the same button as
// every other primary action. Dismiss is deliberately black in both themes, so
// it is never mistaken for the action the notice is asking for.
const primaryButtonClass = 'inline-flex touch-manipulation items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50';
const blackButtonClass = 'inline-flex touch-manipulation items-center justify-center gap-1.5 rounded-lg bg-black px-3.5 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition-colors hover:bg-black/85 disabled:pointer-events-none disabled:opacity-50';

async function readEnvelope<T>(path: string, init?: RequestInit): Promise<T | null> {
  const response = await authenticatedFetch(path, init);
  const body = await response.json().catch(() => ({})) as ApiEnvelope<T>;
  if (!response.ok || body.success === false) {
    throw new Error(body.error?.message || `HTTP ${response.status}`);
  }
  if (!body.data) return null;
  return body.data;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * A small card pinned to the side of the screen, shown only while there is a
 * reason for it: pending updates, a run in progress, or a finished run that
 * needs a restart. Update opens the progress dialog; Dismiss hides the card
 * and never stops the run.
 */
export default function UpdatesPopup() {
  const { t } = useTranslation('common');
  const [overview, setOverview] = useState<UpdatesOverview | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState('');

  const refreshing = useRef(false);
  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const next = await readEnvelope<UpdatesOverview>('/api/updates').catch(() => null);
      if (next) setOverview((current) => current?.job.status === 'running' && next.job.id !== current.job.id ? current : next);
    } finally { refreshing.current = false; }
  }, []);

  useEffect(() => {
    void refresh();
    const visibleRefresh = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    const timer = window.setInterval(visibleRefresh, CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', visibleRefresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibleRefresh);
    };
  }, [refresh]);

  const busy = overview?.check.busy === true;
  useEffect(() => {
    if (!busy) return undefined;
    const timer = window.setInterval(() => { void refresh(); }, 3_000);
    return () => window.clearInterval(timer);
  }, [busy, refresh]);

  const job = overview?.job ?? null;
  const running = job?.status === 'running';

  // While a run is in progress the dialog needs second-by-second progress;
  // that read is cheap and never re-runs the registry/GitHub check.
  useEffect(() => {
    if (!running) return undefined;
    let cancelled = false;
    let pending = false;
    const timer = window.setInterval(() => {
      if (pending) return;
      pending = true;
      void (async () => {
        const next = await readEnvelope<{ job: UpdateJob; restartAvailable: boolean }>('/api/updates/job').catch(() => null);
        if (!next || cancelled) return;
        if (next.job.status !== 'running') {
          window.clearInterval(timer);
          const settled = await readEnvelope<UpdatesOverview>('/api/updates').catch(() => null);
          if (!cancelled && settled) { setOverview(settled); return; }
        }
        if (!cancelled) setOverview((current) => (current ? { ...current, job: next.job, restartAvailable: next.restartAvailable } : current));
      })().finally(() => { pending = false; });
    }, JOB_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [running]);

  const candidates = busy ? [] : (overview?.check.candidates ?? []);
  const signature = candidates.map((candidate) => `${candidate.key}@${candidate.latestVersion}`).join('|');
  // A dismissed notice stays dismissed only for the exact thing it announced.
  // A new release, or the same run finishing with a restart to do, is a new
  // reason to appear, so a dismissal never hides the restart prompt.
  const noticeKey = running && job
    ? `job:${job.id}`
    : job && job.status !== 'idle' && job.status !== 'failed' && job.restartRequired
      ? `restart:${job.id}`
      : candidates.length > 0 ? `available:${signature}` : null;
  const showCard = noticeKey !== null && dismissedKey !== noticeKey && !dialogOpen;

  const startUpdate = async () => {
    setDialogOpen(true);
    setError('');
    if (running) return;
    setStarting(true);
    try {
      const started = await readEnvelope<UpdateJob>('/api/updates/apply', { method: 'POST' });
      if (!started) throw new Error(t('updates.failedToStart'));
      setOverview((current) => (current ? { ...current, job: started } : current));
      setDismissedKey(null);
    } catch (startError) {
      setError(messageOf(startError, t('updates.failedToStart')));
      void refresh();
    } finally {
      setStarting(false);
    }
  };

  const dismiss = () => {
    setDismissedKey(noticeKey);
    setDialogOpen(false);
  };

  const restart = async () => {
    setRestarting(true);
    setError('');
    try {
      await readEnvelope('/api/updates/restart', { method: 'POST' });
      // The server stops to be started again by its supervisor; reload once it
      // answers, so the page is not left holding a dead socket.
      for (let attempt = 0; attempt < RESTART_WAIT_ATTEMPTS; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        try {
          const health = await fetch('/health', { cache: 'no-store' });
          if (health.ok) {
            window.location.reload();
            return;
          }
        } catch {
          // Still restarting.
        }
      }
      throw new Error(t('updates.restartFailed'));
    } catch (restartError) {
      setError(messageOf(restartError, t('updates.restartFailed')));
    } finally {
      setRestarting(false);
    }
  };

  if (!showCard && !dialogOpen) return null;

  const done = job ? job.items.filter((item) => item.status === 'updated' || item.status === 'failed').length : 0;
  const total = job?.items.length ?? 0;
  // A click answers before the server has queued the run, so "starting" has to
  // read as work in progress rather than as an empty finished job.
  const active = running || starting;
  const needsRestart = Boolean(job && job.status !== 'running' && job.status !== 'failed' && job.restartRequired);
  const restartAvailable = overview?.restartAvailable === true;
  const failed = !active && (job?.status === 'failed' || Boolean(error) || Boolean(job?.items.some((item) => item.status === 'failed')));
  const dialogTitle = active ? t('updates.workingTitle')
    : needsRestart ? t('updates.restartTitle')
      : failed ? t('updates.failedTitle')
        : t('updates.doneTitle');

  return (
    <>
      {showCard && job && running ? (
        <aside
          data-updates-popup="running"
          aria-label={t('updates.title')}
          className="fixed right-3 bottom-3 z-70 w-[min(18rem,calc(100vw-1.5rem))] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl sm:right-4 sm:bottom-4"
        >
          <div className="flex items-start gap-2">
            <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-primary" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">{t('updates.workingTitle')}</p>
              <p role="status" aria-live="polite" className="mt-0.5 text-xs text-muted-foreground">
                {t('updates.progressCount', { done, total })}
              </p>
            </div>
          </div>
          <progress aria-label={t('updates.progressCount', { done, total })} value={done} max={total || 1} className="mt-2 h-1.5 w-full accent-primary" />
          <div className="mt-2 flex justify-end">
            <button type="button" className={blackButtonClass} onClick={dismiss}>{t('updates.dismiss')}</button>
          </div>
        </aside>
      ) : null}

      {showCard && needsRestart ? (
        <aside
          data-updates-popup="restart"
          aria-label={t('updates.restartTitle')}
          className="fixed right-3 bottom-3 z-70 w-[min(18rem,calc(100vw-1.5rem))] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl sm:right-4 sm:bottom-4"
        >
          <div className="flex items-start gap-2">
            <RotateCw className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">{t('updates.restartTitle')}</p>
              <p role="status" aria-live="polite" className="mt-0.5 text-xs text-muted-foreground">
                {restartAvailable ? t('updates.restartBody') : t('updates.restartManual')}
              </p>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            {restartAvailable ? (
              <button type="button" className={primaryButtonClass} disabled={restarting} onClick={() => { void restart(); }}>
                {restarting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RotateCw className="size-3.5" aria-hidden />}
                {restarting ? t('updates.restarting') : t('updates.restart')}
              </button>
            ) : null}
            <button type="button" className={blackButtonClass} onClick={dismiss}>
              {restartAvailable ? t('updates.later') : t('updates.dismiss')}
            </button>
          </div>
        </aside>
      ) : null}

      {showCard && !running && !needsRestart && candidates.length > 0 ? (
        <aside
          data-updates-popup="available"
          aria-label={t('updates.title')}
          className="fixed right-3 bottom-3 z-70 w-[min(18rem,calc(100vw-1.5rem))] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl sm:right-4 sm:bottom-4"
        >
          <div className="flex items-start gap-2">
            <ArrowUpCircle className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">{t('updates.title')}</p>
              <p role="status" aria-live="polite" className="mt-0.5 text-xs text-muted-foreground">
                {t('updates.summary', { count: candidates.length })}
              </p>
            </div>
          </div>
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {candidates.slice(0, 4).map((candidate) => (
              <li key={candidate.key} className="truncate">
                <span className="text-foreground">{candidate.label}</span>
                {` ${candidate.currentVersion ?? '?'} → ${candidate.latestVersion}`}
              </li>
            ))}
            {candidates.length > 4 ? <li>{t('updates.more', { count: candidates.length - 4 })}</li> : null}
          </ul>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <button type="button" className={blackButtonClass} onClick={dismiss}>{t('updates.dismiss')}</button>
            <button type="button" className={primaryButtonClass} disabled={starting} onClick={() => { void startUpdate(); }}>
              {starting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {t('updates.update')}
            </button>
          </div>
        </aside>
      ) : null}

      {dialogOpen && job ? (
        <Dialog open onOpenChange={(open) => { if (!open) dismiss(); }}>
          <DialogContent
            aria-labelledby="updates-dialog-title"
            wrapperClassName="z-[10000]"
            className="w-[calc(100vw-2rem)] max-w-lg overflow-hidden rounded-2xl border-border/80 bg-popover p-0 shadow-2xl"
          >
            <DialogTitle id="updates-dialog-title">{dialogTitle}</DialogTitle>
            <div className="border-b border-border px-5 pt-5 pb-4">
              <div className="flex items-start gap-3">
                {needsRestart
                  ? <RotateCw className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                  : failed
                    ? <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
                    : active
                      ? <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-primary" aria-hidden />
                      : <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />}
                <div className="min-w-0">
                  <p className="text-base font-semibold text-foreground">{dialogTitle}</p>
                  <p role="status" aria-live="polite" className="mt-0.5 text-sm text-muted-foreground">
                    {needsRestart
                      ? (restartAvailable ? t('updates.restartBody') : t('updates.restartManual'))
                      : failed ? t('updates.failedSummary')
                        : active
                          ? (total > 0 ? t('updates.progressCount', { done, total }) : t('updates.preparing'))
                          : t('updates.doneSummary')}
                  </p>
                </div>
              </div>
              {total > 0 ? (
                <progress
                  aria-label={t('updates.workingTitle')}
                  value={done}
                  max={total}
                  className="mt-4 h-2 w-full accent-primary"
                />
              ) : null}
            </div>

            <ul className="max-h-64 overflow-y-auto px-5 py-3">
              {job.items.map((item) => (
                <li key={item.key} className="flex items-start gap-2 py-1.5 text-sm">
                  {item.status === 'updated'
                    ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                    : item.status === 'failed'
                      ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
                      : item.status === 'running'
                        ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                        : <span className="mt-1.5 size-2 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden />}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium text-foreground">{item.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {`${item.currentVersion ?? '?'} → ${item.updatedVersion ?? item.latestVersion}`}
                      </span>
                    </div>
                    {item.status === 'running' ? <p className="text-xs text-muted-foreground">{t('updates.applying')}</p> : null}
                    {item.status === 'updated' ? <p className="text-xs text-muted-foreground">{t('updates.updated')}</p> : null}
                    {item.error ? <p className="text-xs break-words text-destructive">{item.error}</p> : null}
                  </div>
                </li>
              ))}
            </ul>

            {overview && overview.check.warnings.length > 0 ? (
              <p className="border-t border-border px-5 py-2 text-xs break-words text-muted-foreground">
                {t('updates.warnings', { count: overview.check.warnings.length })}
                {overview.check.warnings.map((warning, index) => <span key={index} className="mt-1 block">{warning}</span>)}
              </p>
            ) : null}

            {error ? <p className="px-5 pb-2 text-xs break-words text-destructive">{error}</p> : null}

            <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-muted/30 px-5 py-3">
              {needsRestart && restartAvailable ? (
                <button type="button" className={primaryButtonClass} disabled={restarting} onClick={() => { void restart(); }}>
                  {restarting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RotateCw className="size-3.5" aria-hidden />}
                  {restarting ? t('updates.restarting') : t('updates.restart')}
                </button>
              ) : null}
              {failed && !needsRestart ? (
                <button type="button" className={primaryButtonClass} disabled={starting || busy} onClick={() => { void startUpdate(); }}>
                  {t('updates.retry')}
                </button>
              ) : null}
              <button type="button" className={blackButtonClass} onClick={dismiss}>
                {active ? t('updates.dismiss') : t('updates.close')}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
