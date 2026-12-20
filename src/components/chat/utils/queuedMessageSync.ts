import { authenticatedFetch } from '../../../utils/api';

/*
 * A follow-up queued in the composer has to survive the tab and the device that
 * queued it. The durable server scheduler already owns "send this prompt when
 * the session has no run in flight", so a queued plain message is handed to it
 * instead of living only in this browser's storage.
 */

const listeners = new Set<() => void>();

/** The queue panel re-reads the server after a queued send is accepted. */
export function subscribeServerQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyServerQueueChanged(): void {
  listeners.forEach((listener) => listener());
}

export type QueuedFollowUpArgs = {
  sessionId: string | null;
  model: string;
  effort: string;
  prompt: string;
  images?: unknown[];
};

/**
 * Returns true only when the server has durably accepted the message. Anything
 * else - no session, a quick chat, an older server - leaves it in the local
 * queue, which keeps working as before.
 */
export async function queueFollowUpOnServer({ sessionId, model, effort, prompt, images }: QueuedFollowUpArgs): Promise<boolean> {
  if (!sessionId || !prompt.trim()) return false;
  try {
    const response = await authenticatedFetch('/api/chat-schedules', {
      method: 'POST',
      body: JSON.stringify({
        sessionId,
        model: model || '',
        effort: effort || 'default',
        prompt,
        mode: 'idle',
        authorized: true,
        ...(images?.length ? { images } : {}),
      }),
    });
    if (!response.ok) return false;
    notifyServerQueueChanged();
    return true;
  } catch {
    return false;
  }
}
