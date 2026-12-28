/**
 * Follows chat runs for the phone: a quiet status while a run works, an alert
 * when it waits for the user, and the removal of that status when the run ends.
 *
 * The final result itself comes from the provider's own completion path
 * (`notifyRunStopped` / `notifyRunFailed`). A run can also end before it reaches
 * a provider, and its result can be switched off or deduplicated, so the end of
 * a run is checked here a moment later.
 */
import { createHash } from 'node:crypto';

import { notificationPreferencesDb } from '@/modules/database/index.js';
import type { NormalizedMessage } from '@/shared/types.js';

import {
  beginNotificationRun, buildNotificationPayload, createNotificationEvent, notifyRunFailed, notifyUserIfEnabled,
} from './notification-orchestrator.service.js';
import { CHANNEL_WEB_PUSH, FEATURE_RUN_PROGRESS, hasWebPushFeature, sendWebPushNotification } from './web-push.service.js';

/** Short runs end before their status would be worth a message. */
const FIRST_STATUS_MS = 4_000;
const STATUS_INTERVAL_MS = 30_000;
/** The phone drops a status that is not renewed, in case the end never arrives. */
const RENEW_MS = 4 * 60_000;
/** Leaves time to answer in an open window before the phone rings. */
const APPROVAL_DELAY_MS = 3_000;
const RESULT_GRACE_MS = 10_000;
const MAX_STATUS_CHARS = 120;

type Timer = ReturnType<typeof setTimeout>;
type Run = {
  result: ReturnType<typeof beginNotificationRun>;
  userId: number;
  provider: string;
  startedAt: number;
  status: string;
  sentStatus: string | null;
  sentAt: number;
  /** Something about this run is on the phone and must be replaced or removed. */
  shown: boolean;
  approvals: Map<string, Timer>;
  timer: Timer | null;
  lastError: string | null;
};
export type RunNotificationInput = {
  sessionId: string; userId: string | number | null; provider: string; event: NormalizedMessage;
};

const TOOL_STATUS: Record<string, string> = {
  bash: 'Running a command', read: 'Reading files', search: 'Searching the code', find: 'Looking for files',
  edit: 'Editing files', write: 'Writing files', web_search: 'Searching the web', browser: 'Using the browser',
  computer: 'Using the computer', phone: 'Using your phone', task: 'Working with helpers', subagent: 'Working with helpers',
};

const text = (value: unknown): string => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const clip = (value: string): string => value.length > MAX_STATUS_CHARS ? `${value.slice(0, MAX_STATUS_CHARS - 1)}…` : value;

function statusOf(event: NormalizedMessage): string | null {
  switch (event.kind) {
    case 'thinking': return 'Thinking';
    case 'stream_delta': return 'Writing the answer';
    case 'text': return event.role === 'assistant' ? 'Writing the answer' : null;
    case 'tool_use': {
      const name = text(event.toolName);
      return clip(text(event.displayText) || TOOL_STATUS[name.toLowerCase()] || (name ? `Using ${name}` : 'Working'));
    }
    default: return null;
  }
}

/** Lets a push service replace a status the phone has not received yet. */
const topicFor = (sessionId: string): string => createHash('sha256').update(sessionId).digest('base64url').slice(0, 32);

export function createRunNotifications() {
  const runs = new Map<string, Run>();
  const endings = new Map<string, Timer>();

  const push = (sessionId: string, run: Run, code: 'run.progress' | 'run.dismiss') => {
    if (!notificationPreferencesDb.getPreferences(run.userId)?.channels?.[CHANNEL_WEB_PUSH]) return;
    if (!hasWebPushFeature(run.userId, FEATURE_RUN_PROGRESS)) return;
    const payload = buildNotificationPayload(createNotificationEvent({
      provider: run.provider, sessionId, kind: 'progress', code, meta: { status: run.status },
    } as never));
    const data = { ...payload.data, ...(code === 'run.progress' ? { startedAt: run.startedAt } : {}) };
    // Not urgent: a sleeping phone may receive it at its next wake.
    void sendWebPushNotification(run.userId, { ...payload, data }, {
      feature: FEATURE_RUN_PROGRESS, urgency: 'normal', ttl: RENEW_MS / 1000, topic: topicFor(sessionId),
    }).catch((error: unknown) => console.error('Run status push failed:', error));
    if (code === 'run.progress') run.shown = true;
  };

  const schedule = (sessionId: string, run: Run) => {
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    if (run.approvals.size > 0) return;
    const wait = run.sentStatus === null ? run.startedAt + FIRST_STATUS_MS
      : run.sentAt + (run.status === run.sentStatus ? RENEW_MS : STATUS_INTERVAL_MS);
    run.timer = setTimeout(() => {
      run.sentStatus = run.status;
      run.sentAt = Date.now();
      if (run.result.issued) return;
      try { push(sessionId, run, 'run.progress'); }
      catch (error) { console.error('Run status unavailable:', error); }
      schedule(sessionId, run);
    }, Math.max(0, wait - Date.now()));
    run.timer.unref?.();
  };

  const requestApproval = (sessionId: string, run: Run, event: NormalizedMessage) => {
    const requestId = text(event.requestId);
    if (!requestId || run.approvals.has(requestId)) return;
    const timer = setTimeout(() => {
      run.shown = true;
      void notifyUserIfEnabled({
        userId: run.userId,
        event: createNotificationEvent({
          provider: run.provider, sessionId, kind: 'action_required', code: 'permission.required', severity: 'warning',
          meta: { toolName: text(event.toolName) || null }, requiresUserAction: true, dedupeKey: `approval:${requestId}`,
        } as never),
      });
    }, APPROVAL_DELAY_MS);
    timer.unref?.();
    run.approvals.set(requestId, timer);
    schedule(sessionId, run);
  };

  const settleApproval = (sessionId: string, run: Run, requestId: string) => {
    const timer = run.approvals.get(requestId);
    if (!timer) return;
    clearTimeout(timer);
    run.approvals.delete(requestId);
    // The status takes the place of the answered question at once.
    if (run.approvals.size === 0 && run.shown) {
      run.sentStatus = '';
      run.sentAt = 0;
    }
    schedule(sessionId, run);
  };

  const end = (sessionId: string, run: Run, event: NormalizedMessage) => {
    runs.delete(sessionId);
    if (run.timer) clearTimeout(run.timer);
    for (const timer of run.approvals.values()) clearTimeout(timer);
    const failed = event.aborted !== true && typeof event.exitCode === 'number' && event.exitCode !== 0;
    const timer = setTimeout(() => {
      endings.delete(sessionId);
      if (failed && !run.result.issued) {
        void notifyRunFailed({
          userId: run.userId, provider: run.provider, sessionId, error: run.lastError ?? 'The run could not start.',
        } as never);
      }
      if (run.shown && !run.result.pushed) push(sessionId, run, 'run.dismiss');
    }, RESULT_GRACE_MS);
    timer.unref?.();
    endings.set(sessionId, timer);
  };

  return {
    observe({ sessionId, userId: owner, provider, event }: RunNotificationInput): void {
      const userId = Number(owner);
      if (!Number.isInteger(userId) || userId <= 0) return;
      let run = runs.get(sessionId);
      if (!run) {
        clearTimeout(endings.get(sessionId));
        endings.delete(sessionId);
        run = {
          result: beginNotificationRun(sessionId),
          userId, provider, startedAt: Date.now(), status: 'Starting', sentStatus: null, sentAt: 0,
          shown: false, approvals: new Map(), timer: null, lastError: null,
        };
        runs.set(sessionId, run);
        schedule(sessionId, run);
      }
      if (event.kind === 'complete') return end(sessionId, run, event);
      if (event.kind === 'permission_request') return requestApproval(sessionId, run, event);
      if (event.kind === 'permission_cancelled') return settleApproval(sessionId, run, text(event.requestId));
      if (event.kind === 'error') run.lastError = text(event.content) || run.lastError;
      const status = statusOf(event);
      if (!status || status === run.status) return;
      run.status = status;
      if (run.sentStatus !== null) schedule(sessionId, run);
    },
    stop(): void {
      for (const run of runs.values()) {
        if (run.timer) clearTimeout(run.timer);
        for (const timer of run.approvals.values()) clearTimeout(timer);
      }
      runs.clear();
      for (const timer of endings.values()) clearTimeout(timer);
      endings.clear();
    },
  };
}
