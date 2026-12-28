import { useEffect, useRef } from 'react';

import { queuedMessageKey, readQueuedMessages } from '../components/chat/utils/chatStorage';
import { hasComposerOperations } from '../shared/composerFreeze';
import { authenticatedFetch } from '../utils/api';
import { isMobileShell } from '../utils/mobileShell';

import { decideQueuedDispatch } from './useQueuedMessageAutoSend';
import { refreshPhonePush } from './useWebPush';

const HIDDEN_GRACE_MS = 120_000;
const RECHECK_MS = 30_000;
let activeConsumers = 0;

/** Keep the connection for page-local work not tracked by the composer operation registry. */
export function useMobileSocketWork(active: boolean) {
  useEffect(() => {
    if (!active || !isMobileShell()) return;
    activeConsumers += 1;
    return () => { activeConsumers -= 1; };
  }, [active]);
}

function hasLocalWork() {
  if (activeConsumers || hasComposerOperations()) return true;
  // An offscreen session's queue needs the terminal event to auto-send.
  const prefix = queuedMessageKey('');
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const queue = readQueuedMessages(key.slice(prefix.length));
    if (queue.some(item => item.pendingSteer) || decideQueuedDispatch(queue[0], true).action === 'send') return true;
  }
  return false;
}

async function pushCoversChat() {
  const response = await authenticatedFetch('/api/settings/notification-preferences');
  if (!response.ok) return false;
  const { success, preferences } = await response.json();
  const events = preferences?.events;
  return success === true && preferences?.channels?.webPush === true
    && events?.actionRequired === true && events.stop === true && events.error === true;
}

export function useMobileSocketSleep(identity: string | number | null, suspend: () => boolean) {
  const startup = useRef<{ identity: string | number; refresh: ReturnType<typeof refreshPhonePush> } | null>(null);
  const sleeping = useRef(false);
  useEffect(() => {
    if (identity === null || !isMobileShell()) {
      startup.current = null;
      return;
    }
    if (startup.current?.identity !== identity) {
      startup.current = { identity, refresh: refreshPhonePush().catch(() => null) };
    }
    const { refresh } = startup.current;
    let epoch = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async (hiddenEpoch: number) => {
      const hidden = () => epoch === hiddenEpoch && document.visibilityState === 'hidden';
      const current = await refresh;
      if (!hidden() || !current?.()) return;
      try {
        if (!hasLocalWork() && await pushCoversChat() && hidden() && current() && !hasLocalWork() && suspend()) {
          sleeping.current = true;
          return;
        }
      } catch { /* Unknown preferences or unreadable storage: keep the socket. */ }
      if (hidden()) timer = setTimeout(() => void check(hiddenEpoch), RECHECK_MS);
    };
    const reset = () => {
      epoch += 1;
      clearTimeout(timer);
      sleeping.current = false;
    };
    const visibility = () => {
      reset();
      if (document.visibilityState === 'hidden') {
        const hiddenEpoch = epoch;
        timer = setTimeout(() => void check(hiddenEpoch), HIDDEN_GRACE_MS);
      }
    };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      reset();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [identity, suspend]);
  return sleeping;
}
