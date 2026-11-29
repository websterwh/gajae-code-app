import { useEffect, useRef } from 'react';

import { useResumeSignal } from '../../hooks/useResumeSignal';
import { authenticatedFetch } from '../../utils/api';

/**
 * How often an open tab renews its session cookie. The cookie lives twelve
 * hours, so this is far inside the window; the point is that a browser left
 * open overnight never reaches the edge.
 */
const REFRESH_INTERVAL_MS = 5 * 60_000;

type OidcStatus = { configured?: boolean; localAccess?: boolean; noAuth?: boolean };
type AuthShell = { shell?: { desktop?: boolean } };

/**
 * Keeps a signed-in browser signed in while the page is open.
 *
 * The session cookie is the only credential the API and the WebSocket
 * handshake accept. It used to expire on its own after twelve hours with
 * nothing to renew it, which is why a laptop that slept overnight came back to
 * a UI that could still render cached data while every fresh request - the MCP
 * page, a transcript, a job poll - answered "Sign in to continue". The server
 * slides the expiry, and this beats it: on mount, on a timer while visible,
 * and immediately after a sleep or a reconnect.
 *
 * When the cookie is already gone, the tab goes back through the provider,
 * which is silent while its own SSO session lives. A desktop shell, a
 * local-access client, a NO_AUTH deployment and a server without sign-in all
 * legibly have no session to renew, so they are left exactly where they are.
 */
export function useSessionKeepalive(): void {
  const beatRef = useRef<() => void>(() => undefined);

  useResumeSignal(() => beatRef.current());

  useEffect(() => {
    let stopped = false;
    let timer: number | null = null;
    let hasSession = false;

    const stop = () => {
      stopped = true;
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };

    const shouldStay = async (): Promise<boolean> => {
      const [statusResponse, userResponse] = await Promise.all([
        authenticatedFetch('/api/auth/oidc/status'),
        authenticatedFetch('/api/auth/user'),
      ]);
      const status = statusResponse.ok ? await statusResponse.json() as { data?: OidcStatus } : null;
      const user = userResponse.ok ? await userResponse.json() as AuthShell : null;
      if (user?.shell?.desktop) return true;
      if (!status?.data?.configured) return true;
      return Boolean(status.data.localAccess || status.data.noAuth);
    };

    const signInAgain = async () => {
      if (stopped) return;
      if (await shouldStay() || stopped) {
        stop();
        return;
      }
      const returnTo = `${window.location.pathname}${window.location.search}`;
      window.location.assign(`/api/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`);
    };

    const beat = async () => {
      if (stopped) return;
      try {
        if (!hasSession) {
          const session = await authenticatedFetch('/api/auth/oidc/session');
          if (stopped) return;
          if (session.ok) {
            hasSession = true;
          } else if (session.status === 401) {
            // No cookie at all: either this deployment never issued one for
            // this client, or the page outlived it. Only the second case has
            // somewhere to go.
            await signInAgain();
            return;
          } else {
            return;
          }
        }

        const response = await authenticatedFetch('/api/auth/oidc/refresh', { method: 'POST' });
        if (stopped || response.ok || response.status !== 401) return;
        hasSession = false;
        await signInAgain();
      } catch {
        // Offline, or the server is restarting: the next beat tries again.
      }
    };

    beatRef.current = () => { void beat(); };
    void beat();
    timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void beat();
    }, REFRESH_INTERVAL_MS);

    return stop;
  }, []);
}
