import { AlertTriangle, Loader2, RotateCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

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

// Recovery actions keep the app button styles; routine installs need no click.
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
 * reason for it: automatic updates in progress, a failure, or a required
 * restart. Dismiss hides the card without stopping the background run.
 */
export default function UpdatesPopup() {
  const { t } = useTranslation('common');
  const [overview, setOverview] = useState<UpdatesOverview | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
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

  // While a run is in progress the popup shows second-by-second progress;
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
    : job && (job.status === 'failed' || job.items.some(item => item.status === 'failed')) ? `failed:${job.id}`
      : job && job.status !== 'idle' && job.restartRequired
      ? `restart:${job.id}`
      : candidates.length > 0 ? `available:${signature}` : null;
  const showCard = noticeKey !== null && dismissedKey !== noticeKey;

  const attemptedSignature = useRef<string | null>(null);
  const startUpdate = useCallback(async () => {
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
  }, [refresh, running, t]);

  useEffect(() => {
    if (!signature || busy || running || starting || job?.restartRequired || attemptedSignature.current === signature) return;
    // One automatic attempt per confirmed candidate set. The server serializes
    // competing tabs; failures stay visible instead of becoming a retry loop.
    attemptedSignature.current = signature;
    void startUpdate();
  }, [busy, job?.restartRequired, running, signature, starting, startUpdate]);

  const dismiss = () => {
    setDismissedKey(noticeKey);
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

  if (!showCard) return null;

  const done = job ? job.items.filter((item) => item.status === 'updated' || item.status === 'failed').length : 0;
  const total = job?.items.length ?? 0;
  // The automatic request answers before the server has queued the run, so starting must
  // read as work in progress rather than as an empty finished job.
  const active = running || starting;
  const needsRestart = Boolean(job && job.status !== 'running' && job.status !== 'failed' && job.restartRequired);
  const restartAvailable = overview?.restartAvailable === true;
  const failed = !active && (job?.status === 'failed' || Boolean(error) || Boolean(job?.items.some((item) => item.status === 'failed')));


  return (
    <>
      {showCard && job && running ? (
        <aside
          data-updates-popup="running"
          aria-label={t('updates.workingTitle')}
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
          <p className="mt-1 truncate text-xs text-muted-foreground">{job.items.find(item => item.status === 'running')?.label}</p>
          <progress aria-label={t('updates.progressCount', { done, total })} value={done} max={total || 1} className="mt-2 h-1.5 w-full accent-primary" />
          <button type="button" aria-label={t('updates.dismiss')} title="Hide update progress" className="absolute top-2 right-2 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={dismiss}><X className="size-3.5" /></button>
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
                {error || job?.items.some(item => item.status === 'failed') ? <span role="alert" className="mt-1 block text-destructive">{error || job?.items.find(item => item.status === 'failed')?.error || t('updates.failedSummary')}</span> : null}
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

      {showCard && !running && !needsRestart && (candidates.length > 0 || failed) ? (
        <aside data-updates-popup={failed ? 'failed' : 'starting'} aria-label={t('updates.workingTitle')} className="fixed right-3 bottom-3 z-70 w-[min(18rem,calc(100vw-1.5rem))] rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg sm:right-4 sm:bottom-4">
          <div className="flex items-start gap-2.5">
            {failed ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden /> : <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{failed ? t('updates.failedTitle') : t('updates.workingTitle')}</p>
              <p role="status" className="mt-1 text-xs leading-relaxed text-muted-foreground">{error || (failed ? job?.items.find(item => item.status === 'failed')?.error || t('updates.failedSummary') : t('updates.preparing'))}</p>
            </div>
          </div>
          {failed && <div className="mt-2 flex justify-end gap-2"><button type="button" className={blackButtonClass} onClick={dismiss}>{t('updates.dismiss')}</button><button type="button" className={primaryButtonClass} disabled={starting || busy} onClick={() => { void startUpdate(); }}>{t('updates.retry')}</button></div>}
        </aside>
      ) : null}

    </>
  );
}
