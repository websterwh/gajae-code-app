import { useEffect, useRef } from 'react';

/**
 * The events that mean "this page just came back": a laptop lid opened, a
 * phone unlocked, a bfcache restore, or the network returning. Browsers pause
 * timers and sockets while the machine sleeps, so an interval that was running
 * before the sleep is not evidence that anything is still current.
 *
 * A wall-clock gap catches the wakes no event covers: some browsers deliver no
 * `visibilitychange`, `focus`, `pageshow` or `online` when the page was visible
 * the whole time the machine was suspended.
 */
const WAKE_GAP_MS = 60_000;
const HEARTBEAT_MS = 15_000;

export function useResumeSignal(onResume: () => void): void {
  const callback = useRef(onResume);
  callback.current = onResume;

  useEffect(() => {
    let lastTick = Date.now();

    const resume = () => {
      lastTick = Date.now();
      callback.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') resume();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);

    // Timers are throttled while hidden but still fire eventually; the gap is
    // what says whether the machine actually slept.
    const heartbeat = window.setInterval(() => {
      const now = Date.now();
      if (now - lastTick > WAKE_GAP_MS) resume();
      lastTick = now;
    }, HEARTBEAT_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
      window.clearInterval(heartbeat);
    };
  }, []);
}
