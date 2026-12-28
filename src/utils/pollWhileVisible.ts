/**
 * Runs `poll` every `intervalMs` while the page is visible. A hidden page has
 * nobody to show the result to, so its timer is removed instead of waking the
 * device; a poll that fell due meanwhile runs as soon as the page is visible.
 * Pass `catchUp: false` when the caller already refreshes on return.
 */
export function pollWhileVisible(poll: () => void, intervalMs: number, { catchUp = true } = {}): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastRun = Date.now();
  const run = () => {
    lastRun = Date.now();
    poll();
  };
  const sync = () => {
    clearInterval(timer);
    timer = undefined;
    if (document.visibilityState === 'hidden') return;
    if (catchUp && Date.now() - lastRun >= intervalMs) run();
    timer = setInterval(run, intervalMs);
  };

  sync();
  document.addEventListener('visibilitychange', sync);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', sync);
  };
}
