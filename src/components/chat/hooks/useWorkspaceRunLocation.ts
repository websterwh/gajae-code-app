import { useCallback, useState, useSyncExternalStore } from 'react';

const KEY_PREFIX = 'workspace-run-location:';
const CHANGE_EVENT = 'workspace-run-location:changed';

function storageKey(projectId: string) {
  return KEY_PREFIX + encodeURIComponent(projectId);
}

function readChoice(projectId: string | undefined): boolean | null {
  if (!projectId) return null;
  try {
    const value = localStorage.getItem(storageKey(projectId));
    return value === 'worktree' ? true : value === 'workspace' ? false : null;
  } catch { return null; }
}

/** A changed default supersedes every remembered per-project choice. */
export function clearWorkspaceRunLocationChoices() {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
    for (const key of keys) if (key?.startsWith(KEY_PREFIX)) localStorage.removeItem(key);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Without storage there are no persisted choices to supersede.
  }
}

/** Browser-wide default, explicit per-workspace override, and an eligibility
 * guard that always wins. Only explicit user choices are persisted. */
export function useWorkspaceRunLocation(projectId: string | undefined, defaultUseWorktree: boolean, eligible: boolean) {
  const [fallback, setFallback] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const subscribe = useCallback((notify: () => void) => {
    if (!projectId || typeof window === 'undefined') return () => {};
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey(projectId)) notify();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(CHANGE_EVENT, notify);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(CHANGE_EVENT, notify);
    };
  }, [projectId]);
  const snapshot = useCallback(() => readChoice(projectId), [projectId]);
  const saved = useSyncExternalStore(subscribe, snapshot, () => null);
  const remembered = projectId ? fallback.get(projectId) ?? saved : null;
  const setUseWorktree = useCallback((value: boolean) => {
    if (!projectId || !eligible) return;
    try {
      localStorage.setItem(storageKey(projectId), value ? 'worktree' : 'workspace');
      setFallback(current => {
        if (!current.has(projectId)) return current;
        const next = new Map(current);
        next.delete(projectId);
        return next;
      });
      window.dispatchEvent(new Event(CHANGE_EVENT));
    } catch {
      setFallback(current => new Map(current).set(projectId, value));
    }
  }, [projectId, eligible]);
  return { useWorktree: Boolean(projectId && eligible && (remembered ?? defaultUseWorktree)), setUseWorktree };
}
