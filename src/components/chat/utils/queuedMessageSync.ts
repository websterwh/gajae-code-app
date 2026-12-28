import { authenticatedFetch } from '../../../utils/api';

/*
 * A follow-up queued in the composer has to survive the tab and the device that
 * queued it. The durable server scheduler already owns "send this prompt when
 * the session has no run in flight", so a queued plain message is handed to it
 * instead of living only in this browser's storage.
 */

type ServerQueueListener = (created?: Record<string, unknown>) => void;

const listeners = new Set<ServerQueueListener>();

/** The queue panel re-reads the server after a queued send is accepted. */
export function subscribeServerQueue(listener: ServerQueueListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyServerQueueChanged(created?: Record<string, unknown>): void {
  listeners.forEach((listener) => listener(created));
}

export type QueuedFollowUpArgs = {
  requestId: string;
  stillQueued: () => boolean;
  sessionId: string | null;
  model: string;
  effort: string;
  prompt: string;
  images?: unknown[];
};

function retryAfter(ms: number) {
  const page = window;
  const doc = document;
  return new Promise<void>((resolve) => {
    const retry = () => {
      clearTimeout(timer);
      page.removeEventListener('online', retry);
      page.removeEventListener('gajae:queue-retry', retry);
      doc.removeEventListener('visibilitychange', retry);
      resolve();
    };
    const timer = setTimeout(retry, ms);
    window.addEventListener('online', retry);
    window.addEventListener('gajae:queue-retry', retry);
    document.addEventListener('visibilitychange', retry);
  });
}

/** Only a definitive rejection permits fallback to local chat.send. A lost
 * reply may mean the server already ran the message, so reuse the same id. */
export async function queueFollowUpOnServer({ requestId, stillQueued, sessionId, model, effort, prompt, images }: QueuedFollowUpArgs) {
  if (!sessionId || !prompt.trim() || prompt.trimStart().startsWith('/')) return 'local';
  const body = JSON.stringify({
    requestId, sessionId, model: model || '', effort: effort || 'default', prompt, mode: 'idle',
    authorized: true, ...(images?.length ? { images } : {}),
  });
  let delay = 1000;
  let uncertain = false;
  do {
    try {
      const response = await authenticatedFetch('/api/chat-schedules', {
        method: 'POST', body, keepalive: body.length < 16_000, signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) {
        const created = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (created && typeof created.id === 'string') {
          notifyServerQueueChanged(created);
          return 'accepted';
        }
      }
      if ([400, 403, 404, 413, 422].includes(response.status)) return uncertain ? 'review' : 'local';
    } catch {
      // The server may have committed the request before the connection failed.
    }
    uncertain = true;
    if (typeof window === 'undefined' || typeof document === 'undefined') return 'review';
    await retryAfter(delay);
    delay = Math.min(delay * 2, 60_000);
  } while (stillQueued());
  return 'review';
}
