import { appConfigDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { isQuickChatWorkspace } from '@/modules/providers/services/quick-chat-workspace.service.js';
import type { ShutdownRunEntry } from '@/modules/websocket/services/chat-run-registry.service.js';

export const RESTART_RESUME_CONFIG_KEY = 'restartResume.v1';
export const RESTART_RESUME_PROMPT =
  'Continue where you left off after the server restarted. Preserve completed work and tool results; do not repeat completed actions.';

export type PendingRestartResume = {
  sessionId: string;
  userId: number;
  recordedAt: number;
};

type Store = {
  get: (key: string) => string | null | undefined;
  set: (key: string, value: string) => unknown;
};

type ResumeDispatch = (
  sessionId: string,
  prompt: string,
  userId: number,
  model: string,
  effort: string,
  images?: Record<string, unknown>[],
  onAdmitted?: () => void,
) => Promise<'completed' | 'failed' | 'uncertain' | 'busy'>;

type RestartResumeDeps = {
  store?: Store;
  isSessionAvailable?: (sessionId: string) => boolean;
  hasOwner?: (userId: number) => boolean;
};

function defaultIsSessionAvailable(sessionId: string): boolean {
  const row = sessionsDb.getSessionById(sessionId);
  return Boolean(row && row.provider === 'gjc' && !row.isArchived && !isQuickChatWorkspace(sessionId, row.project_path));
}

function defaultHasOwner(userId: number): boolean {
  return Boolean(userDb.getUserById(userId));
}

function parsePendingEntries(raw: string | null | undefined): PendingRestartResume[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const entries: PendingRestartResume[] = [];
    for (const item of parsed) {
      const sessionId = typeof item?.sessionId === 'string' ? item.sessionId.trim() : '';
      const userId = Number(item?.userId);
      const recordedAt = Number(item?.recordedAt);
      if (!sessionId || seen.has(sessionId) || !Number.isSafeInteger(userId) || userId <= 0) continue;
      seen.add(sessionId);
      entries.push({ sessionId, userId, recordedAt: Number.isFinite(recordedAt) ? recordedAt : Date.now() });
    }
    return entries;
  } catch {
    return [];
  }
}

export function createRestartResume(deps: RestartResumeDeps = {}) {
  const store: Store = deps.store ?? appConfigDb;
  const isSessionAvailable = deps.isSessionAvailable ?? defaultIsSessionAvailable;
  const hasOwner = deps.hasOwner ?? defaultHasOwner;
  const pendingSessions = new Set<string>();

  function recordInterruptedRuns(runs: readonly ShutdownRunEntry[]): PendingRestartResume[] {
    const now = Date.now();
    const seen = new Set<string>();
    const entries: PendingRestartResume[] = [];
    for (const run of runs) {
      if (run.provider !== 'gjc') continue;
      const userId = Number(run.userId);
      if (!run.sessionId || seen.has(run.sessionId) || !Number.isSafeInteger(userId) || userId <= 0) continue;
      seen.add(run.sessionId);
      entries.push({ sessionId: run.sessionId, userId, recordedAt: now });
    }
    try {
      store.set(RESTART_RESUME_CONFIG_KEY, JSON.stringify(entries));
    } catch (error) {
      console.warn('[RestartResume] Failed to persist interrupted runs:', error instanceof Error ? error.message : error);
    }
    return entries;
  }

  function isPending(sessionId: string): boolean {
    return pendingSessions.has(sessionId);
  }

  /**
   * Loads persisted interrupted runs, clears the persisted list immediately so
   * a crash during recovery cannot loop infinitely, holds queued follow-ups
   * behind each session until admission settles, and dispatches one retry turn.
   */
  function resumePendingRuns(dispatch: ResumeDispatch): Promise<string[]> {
    let entries: PendingRestartResume[] = [];
    try {
      entries = parsePendingEntries(store.get(RESTART_RESUME_CONFIG_KEY));
      if (entries.length > 0) store.set(RESTART_RESUME_CONFIG_KEY, '[]');
    } catch (error) {
      console.warn('[RestartResume] Failed to read interrupted runs:', error instanceof Error ? error.message : error);
      return Promise.resolve([]);
    }
    if (!entries.length) return Promise.resolve([]);

    const eligible = entries.filter((entry) => isSessionAvailable(entry.sessionId) && hasOwner(entry.userId));
    for (const entry of eligible) pendingSessions.add(entry.sessionId);

    const tasks = eligible.map(async (entry) => {
      try {
        await dispatch(
          entry.sessionId,
          RESTART_RESUME_PROMPT,
          entry.userId,
          '',
          'default',
          undefined,
          () => {
            pendingSessions.delete(entry.sessionId);
          },
        );
      } catch (error) {
        console.warn('[RestartResume] Failed to resume interrupted session:', {
          sessionId: entry.sessionId,
          error: error instanceof Error ? error.message : error,
        });
      } finally {
        pendingSessions.delete(entry.sessionId);
      }
      return entry.sessionId;
    });
    return Promise.all(tasks);
  }

  return {
    recordInterruptedRuns,
    isPending,
    resumePendingRuns,
  };
}
