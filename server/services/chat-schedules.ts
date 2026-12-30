import { randomUUID } from 'node:crypto';

import express from 'express';

import { getConnection, sessionsDb, userDb } from '@/modules/database/index.js';
import { isQuickChatWorkspace } from '@/modules/providers/services/quick-chat-workspace.service.js';
import { providerQuotaService } from '@/modules/providers/services/provider-quota.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import { filterImagesToUploadStore } from '@/modules/websocket/services/chat-websocket.service.js';
import type { AnyRecord } from '@/shared/types.js';
import { asyncHandler } from '@/shared/utils.js';

import { requestProductionSchedule } from './gjc-job-orchestrator.js';

type Outcome = 'completed' | 'failed' | 'uncertain' | 'busy';
type ScheduledTurn = (sessionId: string, prompt: string, owner: number, model: string, effort: string, images?: AnyRecord[], onAdmitted?: () => void) => Promise<Outcome>;
type ScheduleRequest = (method: string, payload: Record<string, unknown>) => Promise<unknown>;
type ScheduleDependencies = {
  scheduleRequest?: ScheduleRequest;
  isSessionProcessing?: (sessionId: string) => boolean;
  isSessionPendingResume?: (sessionId: string) => boolean;
  isSessionAvailable?: (sessionId: string) => boolean;
  hasOwner?: (ownerId: number) => boolean;
  deleteAttachments?: (scheduleId: string) => void;
  /** Tells every open browser to re-read its queue. */
  onChange?: () => void;
};
type Schedule = { id: string; owner: string; sessionId: string; model: string; effort: string; prompt: string; mode: 'time' | 'quota' | 'idle'; dueAt: number; attempt: number; images?: AnyRecord[] };
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
type AuthRequest = express.Request & { user?: { id?: unknown } };

function saveScheduleAttachments(scheduleId: string, images: AnyRecord[]): void {
  if (!images.length) return;
  try {
    getConnection()
      .prepare('INSERT OR REPLACE INTO schedule_attachments (schedule_id, attachments_json, created_at) VALUES (?, ?, ?)')
      .run(scheduleId, JSON.stringify(images), Date.now());
  } catch { /* schedule_attachments unavailable */ }
}

function readScheduleAttachments(scheduleId: string): AnyRecord[] {
  try {
    const row = getConnection()
      .prepare('SELECT attachments_json FROM schedule_attachments WHERE schedule_id = ?')
      .get(scheduleId) as { attachments_json?: string } | undefined;
    if (!row?.attachments_json) return [];
    const parsed = JSON.parse(row.attachments_json);
    return Array.isArray(parsed) ? filterImagesToUploadStore(parsed) : [];
  } catch {
    return [];
  }
}

function deleteScheduleAttachments(scheduleId: string): void {
  try {
    getConnection().prepare('DELETE FROM schedule_attachments WHERE schedule_id = ?').run(scheduleId);
  } catch { /* schedule_attachments unavailable */ }
}

function ownerOf(req: AuthRequest): string | null {
  const id = Number(req.user?.id);
  return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
}

function availableSession(id: string) {
  const row = sessionsDb.getSessionById(id);
  return row && row.provider === 'gjc' && !row.isArchived && !isQuickChatWorkspace(id, row.project_path) ? row : null;
}

function directProvider(model: string): string | null {
  const match = /^([a-zA-Z0-9_.-]+)\/.+$/u.exec(model);
  return match?.[1] ?? null;
}

export async function quotaResetAt(model: string): Promise<number | null> {
  const provider = directProvider(model);
  const snapshot = await providerQuotaService.getModelQuota(model);
  const entry = snapshot.providers.find(row => row.provider === provider);
  if (!entry || entry.stale || entry.status !== 'ok') return null;
  if (!entry.windows.length || entry.windows.some(window => typeof window.remainingPercent !== 'number')) return null;
  const exhausted = entry.windows.filter(window => window.remainingPercent === 0);
  const candidates = exhausted.length ? exhausted : [...entry.windows].sort((a,b) => a.remainingPercent! - b.remainingPercent!).slice(0,1);
  if (candidates.some(window => !window.resetAt)) return null;
  const reset = Math.max(...candidates.map(window => Date.parse(window.resetAt!)));
  return Number.isFinite(reset) && reset > Date.now() ? reset : null;
}

export async function quotaAvailable(schedule: Pick<Schedule, 'model' | 'dueAt'>): Promise<boolean> {
  const snapshot = await providerQuotaService.getModelQuota(schedule.model);
  const entry = snapshot.providers.find(row => row.provider === directProvider(schedule.model));
  return Boolean(entry && entry.status === 'ok' && !entry.stale
    && Date.parse(entry.fetchedAt) >= schedule.dueAt && entry.windows.length
    && entry.windows.every(window => typeof window.remainingPercent === 'number' && window.remainingPercent > 0));
}

function withAttachments<T extends { id: string }>(task: T): T & { images?: AnyRecord[] } {
  const images = readScheduleAttachments(task.id);
  return images.length ? { ...task, images } : task;
}

export function createChatSchedules(dispatch: ScheduledTurn, deps: ScheduleDependencies = {}) {
  const scheduleRequest = deps.scheduleRequest ?? requestProductionSchedule;
  const isSessionProcessing = deps.isSessionProcessing ?? ((sessionId: string) => chatRunRegistry.isProcessing(sessionId));
  const isSessionPendingResume = deps.isSessionPendingResume ?? (() => false);
  const isSessionAvailable = deps.isSessionAvailable ?? ((sessionId: string) => Boolean(availableSession(sessionId)));
  const hasOwner = deps.hasOwner ?? ((ownerId: number) => Boolean(userDb.getUserById(ownerId)));
  const removeAttachments = deps.deleteAttachments ?? deleteScheduleAttachments;
  const announce = () => deps.onChange?.();
  const router = express.Router();
  let timer: ReturnType<typeof setInterval> | undefined;
  let polling = false;
  let stopping = true;
  const running = new Set<string>();
  const admitting = new Set<string>();

  router.get('/', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const after = typeof req.query.after === 'string' && req.query.after.length <= 128 ? req.query.after : '';
    const page = await requestProductionSchedule('list', { owner, after }) as { items?: Schedule[]; next?: string | null };
    if (Array.isArray(page?.items)) {
      page.items = page.items.map(withAttachments);
    }
    return res.json(page);
  }));

  router.post('/', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const body = req.body ?? {};
    const { sessionId, model, effort, prompt, mode, intervalMs, requestId } = body;
    if (requestId !== undefined && (typeof requestId !== 'string' || !UUID.test(requestId))) return res.status(400).json({ error: 'Invalid request id.' });
    // A client whose answer got lost repeats its request with the same id. The
    // message may have run since, so this comes before every other check.
    if (requestId) {
      const known = await scheduleRequest('get', { id: requestId, owner }) as Schedule | null;
      if (known) return res.status(200).json(withAttachments(known));
    }
    if (typeof sessionId !== 'string' || !availableSession(sessionId)) return res.status(400).json({ error: 'Choose an existing, persistent GJC session.' });
    const hasValidModel = typeof model === 'string' && model.length <= 256 && (mode === 'quota' ? Boolean(directProvider(model)) : (model === '' || Boolean(directProvider(model))));
    if (!hasValidModel
      || typeof effort !== 'string' || effort.length > 32 || !effort
      || typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > 16_000 || prompt.trimStart().startsWith('/')
      || !['time','quota','idle'].includes(mode) || body.authorized !== true) {
      return res.status(400).json({ error: 'Choose an explicit provider/model, enter a plain message and confirm authorized unattended use.' });
    }
    if (intervalMs !== undefined && intervalMs !== null && (mode !== 'time' || !Number.isSafeInteger(intervalMs) || intervalMs < 60_000 || intervalMs > 31_536_000_000)) {
      return res.status(400).json({ error: 'Invalid recurrence interval.' });
    }
    const now = Date.now();
    const dueAt = mode === 'quota' ? await quotaResetAt(model) : mode === 'idle' ? now : body.dueAt;
    if (typeof dueAt !== 'number' || !Number.isSafeInteger(dueAt) || dueAt < now || dueAt > now + 31_536_000_000) {
      return res.status(400).json({ error: mode === 'quota' ? 'No fresh quota reset time is available for the selected model. Refresh its quota and try again.' : 'Choose a future time within one year.' });
    }
    const images = filterImagesToUploadStore(body.images);
    const id = requestId ?? randomUUID();
    const task = { id, sessionId, model, effort, prompt, mode, intervalMs: intervalMs ?? null, dueAt };
    await scheduleRequest('create', { ...task, owner });
    if (images.length) saveScheduleAttachments(id, images);
    announce();
    // The whole record, so the composer can show its queued card at once.
    return res.status(201).json({ ...task, state: 'scheduled', ...(images.length ? { images } : {}) });
  }));

  router.get('/:id', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const { id } = req.params;
    if (typeof id !== 'string') return res.status(400).json({ error: 'Invalid schedule id.' });
    // The list carries only a prompt preview; the editor and the expanded view
    // need the whole message.
    const task = await requestProductionSchedule('get', { id, owner }) as Schedule | null;
    if (!task) return res.status(404).json({ error: 'Schedule not found.' });
    return res.json(withAttachments(task));
  }));

  router.patch('/:id', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const { id } = req.params;
    const prompt = (req.body ?? {}).prompt;
    if (typeof id !== 'string' || typeof prompt !== 'string' || !prompt.trim()
      || Buffer.byteLength(prompt) > 16_000 || prompt.trimStart().startsWith('/')) {
      return res.status(400).json({ error: 'Enter a plain message without a leading slash.' });
    }
    const changed = await requestProductionSchedule('update', { id, owner, prompt });
    return res.status(changed ? 200 : 409).json(changed ? { success: true, prompt } : { error: 'Schedule not found or no longer editable.' });
  }));

  router.post('/:id/:action', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const { id, action } = req.params;
    if (typeof id !== 'string' || typeof action !== 'string' || !['pause','resume','cancel'].includes(action)) return res.status(400).json({ error: 'Invalid schedule action.' });
    const changed = await requestProductionSchedule('control', { id, owner, action, now: Date.now() });
    if (changed && action === 'cancel') deleteScheduleAttachments(id);
    if (changed) deps.onChange?.();
    return res.status(changed ? 200 : 409).json(changed ? { success: true } : { error: 'Schedule not found or action not available.' });
  }));

  router.delete('/:id', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const { id } = req.params;
    if (typeof id !== 'string') return res.status(400).json({ error: 'Invalid schedule id.' });
    const deleted = await scheduleRequest('delete', { id, owner });
    if (deleted) { removeAttachments(id); announce(); }
    return res.status(deleted ? 200 : 409).json(deleted ? { success: true } : { error: 'Schedule not found or currently running.' });
  }));

  async function tick() {
    if (stopping || polling || admitting.size >= 4) return;
    polling = true;
    try {
      const task = await scheduleRequest('due', { now: Date.now() }) as Schedule | null;
      if (!task?.id || stopping) return;
      const defer = (ms: number) => scheduleRequest('defer', { id: task.id, attempt: task.attempt, checkAt: Date.now() + ms });
      // A queued follow-up waits only for the turn it follows (or a restart
      // resume for that interrupted turn), so recheck on the next tick instead
      // of leaving it up to 15 s late after that turn ends.
      if (isSessionProcessing(task.sessionId) || isSessionPendingResume(task.sessionId) || running.has(task.sessionId)) { await defer(5_000); return; }
      if (isSessionAvailable(task.sessionId) && hasOwner(Number(task.owner)) && task.mode === 'quota' && !(await quotaAvailable(task))) { await defer(60_000); return; }
      if (stopping) return;
      const claimed = await scheduleRequest('claim', { id: task.id, attempt: task.attempt, now: Date.now() });
      if (claimed !== true) return;
      running.add(task.sessionId);
      admitting.add(task.id);
      announce();
      void (async () => {
        let outcome: Outcome = 'uncertain';
        let settled = false;
        let settlePromise: Promise<void> | null = null;
        const settle = (finalOutcome: Outcome): Promise<void> => {
          if (settled) return settlePromise ?? Promise.resolve();
          settled = true;
          admitting.delete(task.id);
          settlePromise = (async () => {
            try {
              await scheduleRequest('finish', { id: task.id, attempt: task.attempt + 1, now: Date.now(), outcome: finalOutcome });
              if (finalOutcome === 'completed') removeAttachments(task.id);
              announce();
            } catch { console.warn('[Schedules] Could not persist turn outcome; recovery requires review.'); }
          })();
          return settlePromise;
        };
        const images = readScheduleAttachments(task.id);
        try {
          outcome = stopping ? 'busy' : (!isSessionAvailable(task.sessionId) || !hasOwner(Number(task.owner))) ? 'failed'
            : await dispatch(
                task.sessionId,
                task.prompt,
                Number(task.owner),
                task.model,
                task.effort,
                images,
                () => {
                  admitting.delete(task.id);
                  // Once an idle follow-up enters the session turn, its queue
                  // job is done; a restart or turn failure later must not put it
                  // back into the composer queue as failed or needing review.
                  if (task.mode === 'idle') void settle('completed');
                },
              );
        } catch { /* unknown admission is never automatically retried */ }
        finally {
          admitting.delete(task.id);
          await settle(outcome);
          running.delete(task.sessionId);
        }
      })();
    } catch { console.warn('[Schedules] Native scheduler authority is unavailable.'); }
    finally { polling = false; }
  }

  return {
    router,
    start() { if (timer) return; stopping = false; timer = setInterval(() => { void tick(); }, 5_000); timer.unref(); void tick(); },
    stop() { stopping = true; if (timer) clearInterval(timer); timer = undefined; },
  };
}
