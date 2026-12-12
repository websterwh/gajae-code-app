import type { RealtimeClientConnection } from '@/shared/types.js'; // the socket shape every service shares

// Keep the numeric transport boundary independent from the ws package for shared publishers.
export const WS_OPEN_STATE = 1; // matches WebSocket.OPEN

// Services retain actual connections here so lifecycle ownership remains with each handler.
export const connectedClients = new Set<RealtimeClientConnection>(); // every live UI socket

// Which sockets are watching which session. A run a browser starts already has
// that browser's socket; a run the server starts itself (a scheduled or queued
// send) has none, so it needs the tabs that were subscribed before it began.
export const sessionSubscribers = new Map<string, Set<RealtimeClientConnection>>();

export function subscribeSession(sessionId: string, connection: RealtimeClientConnection): void {
  const subscribers = sessionSubscribers.get(sessionId) ?? new Set<RealtimeClientConnection>();
  subscribers.add(connection);
  sessionSubscribers.set(sessionId, subscribers);
}

export function detachSessionSubscriptions(connection: RealtimeClientConnection): void {
  for (const [sessionId, subscribers] of sessionSubscribers) {
    subscribers.delete(connection);
    if (!subscribers.size) sessionSubscribers.delete(sessionId);
  }
}
