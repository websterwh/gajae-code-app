import { useEffect, useRef } from 'react';

import { isMobileShell } from '../utils/mobileShell';
import { pollWhileVisible } from '../utils/pollWhileVisible';

/**
 * The events that mean "this page just came back": a laptop lid opened, a
 * phone unlocked, a bfcache restore, or the network returning. Browsers pause
 * timers and sockets while the machine sleeps, so an interval that was running
 * before the sleep is not evidence that anything is still current.
 *
 * A wall-clock gap catches the wakes no event covers: some browsers deliver no
 * `visibilitychange`, `focus`, `pageshow` or `online` when the page was visible
 * the whole time the machine was suspended.
 *
 * The Android app stays alive behind other apps, where every network change and
 * every doze would count as a return and refetch everything for nobody. There a
 * hidden page has not come back: becoming visible is what reports it.
 */
const WAKE_GAP_MS = 60_000;
const HEARTBEAT_MS = 15_000;

export function useResumeSignal(onResume: () => void): void {
  const callback = useRef(onResume);
  callback.current = onResume;

  useEffect(() => {
    let lastTick = Date.now();
    const mobileShell = isMobileShell();

    const resume = () => {
      if (mobileShell && document.visibilityState === 'hidden') return;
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
    const beat = () => {
      const now = Date.now();
      if (now - lastTick > WAKE_GAP_MS) resume();
      lastTick = now;
    };
    const heartbeat = mobileShell ? undefined : window.setInterval(beat, HEARTBEAT_MS);
    const stopVisibleHeartbeat = mobileShell ? pollWhileVisible(beat, HEARTBEAT_MS, { catchUp: false }) : undefined;

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
      window.clearInterval(heartbeat);
      stopVisibleHeartbeat?.();
    };
  }, []);
}
