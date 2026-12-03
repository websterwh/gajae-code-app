import { randomUUID } from 'node:crypto';

import express from 'express';

import { sessionsDb, userDb } from '@/modules/database/index.js';
import { isQuickChatWorkspace } from '@/modules/providers/services/quick-chat-workspace.service.js';
import { providerQuotaService } from '@/modules/providers/services/provider-quota.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import { asyncHandler } from '@/shared/utils.js';

import { requestProductionSchedule } from './gjc-job-orchestrator.js';

type Outcome = 'completed' | 'failed' | 'uncertain' | 'busy';
type ScheduledTurn = (sessionId: string, prompt: string, owner: number, model: string, effort: string) => Promise<Outcome>;
type Schedule = { id: string; owner: string; sessionId: string; model: string; effort: string; prompt: string; mode: 'time' | 'quota' | 'idle'; dueAt: number; attempt: number };
type AuthRequest = express.Request & { user?: { id?: unknown } };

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
  // The display DTO merges model pools; it cannot authorize a model-specific run.
  if (provider === 'google-antigravity' || provider === 'google') return null;
  const snapshot = await providerQuotaService.getProviderQuota({ refresh: true });
  const entry = snapshot.providers.find(row => row.provider === provider);
  if (!entry || entry.stale || entry.status !== 'ok' || entry.accounts !== 1) return null;
  const known = entry.windows.filter(window => typeof window.remainingPercent === 'number' && window.resetAt);
  const exhausted = known.filter(window => window.remainingPercent === 0);
  const candidates = exhausted.length ? exhausted : [...known].sort((a,b) => a.remainingPercent! - b.remainingPercent!).slice(0,1);
  const reset = Math.max(...candidates.map(window => Date.parse(window.resetAt!)));
  return Number.isFinite(reset) && reset > Date.now() ? reset : null;
}

async function quotaAvailable(schedule: Schedule): Promise<boolean> {
  if (['google-antigravity', 'google'].includes(directProvider(schedule.model) ?? '')) return false;
  const snapshot = await providerQuotaService.getProviderQuota({ refresh: true });
  const entry = snapshot.providers.find(row => row.provider === directProvider(schedule.model));
  return Boolean(entry && entry.status === 'ok' && !entry.stale && entry.accounts === 1
    && Date.parse(entry.fetchedAt) >= schedule.dueAt && entry.windows.length
    && entry.windows.every(window => typeof window.remainingPercent === 'number' && window.remainingPercent > 0));
}

export function createChatSchedules(dispatch: ScheduledTurn) {
  const router = express.Router();
  let timer: ReturnType<typeof setInterval> | undefined;
  let polling = false;
  let stopping = true;
  const running = new Set<string>();

  router.get('/', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const after = typeof req.query.after === 'string' && req.query.after.length <= 128 ? req.query.after : '';
    return res.json(await requestProductionSchedule('list', { owner, after }));
  }));

  router.post('/', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const body = req.body ?? {};
    const { sessionId, model, effort, prompt, mode, intervalMs } = body;
    if (typeof sessionId !== 'string' || !availableSession(sessionId)) return res.status(400).json({ error: 'Choose an existing, persistent GJC session.' });
    if (typeof model !== 'string' || model.length > 256 || !directProvider(model)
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
      return res.status(400).json({ error: mode === 'quota' ? 'No unambiguous provider-wide quota reset is available. Model-specific quota pools require date/time or idle scheduling.' : 'Choose a future time within one year.' });
    }
    return res.status(201).json(await requestProductionSchedule('create', { id: randomUUID(), owner, sessionId, model, effort, prompt, mode, intervalMs: intervalMs ?? null, dueAt }));
  }));

  router.post('/:id/:action', asyncHandler(async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return res.status(401).json({ error: 'Authentication required.' });
    const { id, action } = req.params;
    if (typeof id !== 'string' || typeof action !== 'string' || !['pause','resume','cancel'].includes(action)) return res.status(400).json({ error: 'Invalid schedule action.' });
    const changed = await requestProductionSchedule('control', { id, owner, action, now: Date.now() });
    return res.status(changed ? 200 : 409).json(changed ? { success: true } : { error: 'Schedule not found or action not available.' });
  }));

  async function tick() {
    if (stopping || polling || running.size >= 4) return;
    polling = true;
    try {
      const task = await requestProductionSchedule('due', { now: Date.now() }) as Schedule | null;
      if (!task?.id || stopping) return;
      const defer = (ms: number) => requestProductionSchedule('defer', { id: task.id, attempt: task.attempt, checkAt: Date.now() + ms });
      if (chatRunRegistry.isProcessing(task.sessionId) || running.has(task.sessionId)) { await defer(15_000); return; }
      if (availableSession(task.sessionId) && userDb.getUserById(Number(task.owner)) && task.mode === 'quota' && !(await quotaAvailable(task))) { await defer(60_000); return; }
      if (stopping) return;
      const claimed = await requestProductionSchedule('claim', { id: task.id, attempt: task.attempt, now: Date.now() });
      if (claimed !== true) return;
      running.add(task.sessionId);
      void (async () => {
        let outcome: Outcome = 'uncertain';
        try {
          outcome = stopping ? 'busy' : (!availableSession(task.sessionId) || !userDb.getUserById(Number(task.owner))) ? 'failed'
            : await dispatch(task.sessionId, task.prompt, Number(task.owner), task.model, task.effort);
        } catch { /* unknown admission is never automatically retried */ }
        try {
          await requestProductionSchedule('finish', { id: task.id, attempt: task.attempt + 1, now: Date.now(), outcome });
        } catch { console.warn('[Schedules] Could not persist turn outcome; recovery requires review.'); }
        finally { running.delete(task.sessionId); }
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
