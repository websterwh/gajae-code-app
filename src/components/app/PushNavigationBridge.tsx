import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

import { isMobileShell, listenForMobileNavigation } from '../../utils/mobileShell';
import { playPushNotificationSound } from '../../utils/notificationSound';

const SESSION_PATH = /^\/session\/[A-Za-z0-9._:-]{1,128}$/u;

/**
 * The push worker (public/sw.js) posts `notification:navigate` after focusing
 * an open window; only a session route or the root is accepted from it.
 */
export function pushNavigationPath(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const { type, urlPath } = message as { type?: unknown; urlPath?: unknown };
  if (type !== 'notification:navigate' || typeof urlPath !== 'string') return null;
  return urlPath === '/' || SESSION_PATH.test(urlPath) ? urlPath : null;
}

/** The page the Android app asks to reopen, relative to the router; the root is already open. */
export function restoredPath(path: unknown): string | null {
  return typeof path === 'string' && (SESSION_PATH.test(path) || path === '/stats' || path === '/acp') ? path : null;
}

export default function PushNavigationBridge() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!isMobileShell()) return undefined;
    return listenForMobileNavigation((sessionId) => {
      const path = pushNavigationPath({ type: 'notification:navigate', urlPath: `/session/${String(sessionId)}` });
      if (path) navigate(path);
    }, (saved) => {
      const path = restoredPath(saved);
      // The app always starts at the root; anywhere else the user has already moved on.
      if (path && window.location.pathname === '/') navigate(path, { replace: true });
    });
  }, [navigate]);
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
    const receive = (event: MessageEvent) => {
      // The worker waits briefly for this acknowledgment before deciding
      // whether to use the system sound. An expired request must not play.
      if (event.data?.type === 'notification:sound' && event.ports[0]) {
        const port = event.ports[0];
        const deadline = event.data.deadline;
        if (typeof deadline !== 'number' || !Number.isFinite(deadline)) { port.postMessage(false); return; }
        void playPushNotificationSound(deadline).then(handled => port.postMessage(handled), () => port.postMessage(false));
        return;
      }
      const path = pushNavigationPath(event.data);
      if (path) navigate(path);
    };
    navigator.serviceWorker.addEventListener('message', receive);
    return () => navigator.serviceWorker.removeEventListener('message', receive);
  }, [navigate]);
  return null;
}
