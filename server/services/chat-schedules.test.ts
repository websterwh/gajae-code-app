import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection, initializeDatabase, sessionsDb } from '../modules/database/index.js';
import { providerQuotaService } from '../modules/providers/services/provider-quota.service.js';
import type { ProviderQuotaSnapshot } from '../../shared/providerQuota.js';

import { createChatSchedules, quotaAvailable, quotaResetAt } from './chat-schedules.js';

const now = Date.now();
const snapshot = (remaining: number, resets: number[]): ProviderQuotaSnapshot => ({ fetchedAt: new Date(now).toISOString(), providers: [{
  provider: 'google-antigravity', providerName: 'Antigravity', accounts: 2, status: 'ok', stale: false, fetchedAt: new Date(now).toISOString(),
  windows: resets.map((reset, i) => ({ id: `${i}`, label: `${i}`, remainingPercent: remaining, resetAt: new Date(reset).toISOString() })),
}] });

test('Google scheduled sends request the exact selected model and wait for all blocking windows', async t => {
  const models: string[] = [];
  t.mock.method(providerQuotaService, 'getModelQuota', async (model: string) => { models.push(model); return snapshot(0, [now + 60_000, now + 3600_000]); });
  assert.equal(await quotaResetAt('google-antigravity/gemini-pro'), now + 3600_000);
  assert.deepEqual(models, ['google-antigravity/gemini-pro']);
  assert.equal(await quotaAvailable({ model: 'google-antigravity/gemini-pro', dueAt: now - 1 }), false);
});

test('dispatch rechecks the selected model and accepts only fresh available quota', async t => {
  let result = snapshot(20, [now + 60_000]);
  const models: string[] = [];
  t.mock.method(providerQuotaService, 'getModelQuota', async (model: string) => { models.push(model); return result; });
  const schedule = { model: 'google-antigravity/claude-sonnet', dueAt: now - 1 };
  assert.equal(await quotaAvailable(schedule), true);
  assert.deepEqual(models, [schedule.model]);
  result.providers[0]!.stale = true;
  assert.equal(await quotaAvailable(schedule), false);
  result = snapshot(20, [now + 60_000]);
  assert.equal(await quotaAvailable({ ...schedule, dueAt: now + 1 }), false);
  delete result.providers[0]!.windows[0]!.remainingPercent;
  assert.equal(await quotaAvailable(schedule), false);
});

test('missing reset on an exhausted window cannot select another window’s reset', async t => {
  const result = snapshot(0, [now + 60_000, now + 3600_000]);
  delete result.providers[0]!.windows[1]!.resetAt;
  t.mock.method(providerQuotaService, 'getModelQuota', async () => result);
  assert.equal(await quotaResetAt('google-antigravity/gemini-pro'), null);
});

test('idle queued follow-up finishes as completed on admission even if the turn later fails', async () => {
  const finishes: Array<{ id: string; outcome: string }> = [];
  const deletedAttachments: string[] = [];
  const dueQueue = [{
    id: 'idle-1', owner: '1', sessionId: 'sess-1', model: 'anthropic/claude-opus-5-6',
    effort: 'medium', prompt: 'follow up', mode: 'idle' as const, dueAt: now, attempt: 0,
  }];
  let rejectTurn!: (err: Error) => void;
  let admitTurn!: () => void;
  const scheduler = createChatSchedules(
    (_sessionId, _prompt, _owner, _model, _effort, _images, onAdmitted) => {
      admitTurn = () => onAdmitted?.();
      return new Promise((_, reject) => { rejectTurn = reject; });
    },
    {
      scheduleRequest: async (method, payload) => {
        if (method === 'due') return dueQueue.shift() ?? null;
        if (method === 'claim') return true;
        if (method === 'finish') {
          finishes.push({ id: String(payload.id), outcome: String(payload.outcome) });
          return true;
        }
        return null;
      },
      isSessionProcessing: () => false,
      isSessionAvailable: () => true,
      hasOwner: () => true,
      deleteAttachments: (id) => { deletedAttachments.push(id); },
    },
  );
  scheduler.start();
  try {
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(finishes, [], 'must remain running before prompt admission');
    admitTurn();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(finishes, [{ id: 'idle-1', outcome: 'completed' }]);
    assert.deepEqual(deletedAttachments, ['idle-1']);
    rejectTurn(new Error('429 rate limit 25m later'));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(finishes, [{ id: 'idle-1', outcome: 'completed' }], 'must not re-finish as failed or uncertain after admission');
  } finally {
    scheduler.stop();
  }
});

test('timed schedules stay running until turn completion and admitted turns free pre-admission slots', async () => {
  const finishes: Array<{ id: string; outcome: string }> = [];
  const tasks = Array.from({ length: 5 }, (_, i) => ({
    id: `time-${i}`, owner: '1', sessionId: `sess-${i}`, model: 'anthropic/claude-opus-5-6',
    effort: 'medium', prompt: `msg-${i}`, mode: 'time' as const, dueAt: now, attempt: 0,
  }));
  const resolvers = new Map<string, (outcome: 'completed' | 'failed') => void>();
  const scheduler = createChatSchedules(
    (sessionId, _prompt, _owner, _model, _effort, _images, onAdmitted) => {
      onAdmitted?.();
      return new Promise((resolve) => { resolvers.set(sessionId, resolve); });
    },
    {
      scheduleRequest: async (method, payload) => {
        if (method === 'due') return tasks.shift() ?? null;
        if (method === 'claim') return true;
        if (method === 'finish') {
          finishes.push({ id: String(payload.id), outcome: String(payload.outcome) });
          return true;
        }
        return null;
      },
      isSessionProcessing: () => false,
      isSessionAvailable: () => true,
      hasOwner: () => true,
      deleteAttachments: () => {},
    },
  );
  scheduler.start();
  try {
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(resolvers.size, 1);
    assert.deepEqual(finishes, [], 'timed schedule stays running while turn is active');
    // Verify pre-admission slot was released by triggering subsequent ticks via stop/start.
    for (let i = 0; i < 4; i++) {
      scheduler.stop();
      scheduler.start();
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(resolvers.size, 5, 'five admitted turns across sessions must not exhaust pre-admission slots');
    resolvers.get('sess-0')!('failed');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(finishes, [{ id: 'time-0', outcome: 'failed' }]);
    for (const [id, resolve] of resolvers) if (id !== 'sess-0') resolve('completed');
    await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    scheduler.stop();
  }
});

test('a repeated queue request is answered without queueing the message again', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'chat-schedules-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.db');
  await initializeDatabase();
  sessionsDb.createAppSession('queue-session', 'gjc', '/workspace/demo');
  const stored = new Map<string, Record<string, unknown>>();
  const schedules = createChatSchedules(async () => 'completed', {
    scheduleRequest: async (method, payload) => {
      if (method === 'get') return stored.get(String(payload.id)) ?? null;
      assert.equal(method, 'create');
      stored.set(String(payload.id), { ...payload, state: 'scheduled' });
      return { id: payload.id };
    },
  });
  const app = express();
  app.use(express.json(), (request, _response, next) => { (request as unknown as { user: unknown }).user = { id: 1 }; next(); }, schedules.router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const queue = (requestId: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'queue-session', model: '', effort: 'default', prompt: 'next', mode: 'idle', authorized: true, requestId }),
  });
  const id = '4f9b1c3e-0a5d-4a86-9b1e-2f6d8c7a1b20';
  const first = await queue(id);
  assert.equal(first.status, 201);
  const { dueAt, ...record } = await first.json() as Record<string, unknown>;
  assert.equal(typeof dueAt, 'number');
  assert.deepEqual(record, { id, sessionId: 'queue-session', model: '', effort: 'default', prompt: 'next', mode: 'idle', intervalMs: null, state: 'scheduled' },
    'the queued card is drawn from this answer');
  sessionsDb.updateSessionIsArchived('queue-session', true);
  const repeated = await queue(id);
  assert.equal(repeated.status, 200, 'the answer does not depend on what happened since');
  assert.deepEqual(await repeated.json(), stored.get(id));
  assert.equal(stored.size, 1);
  assert.equal((await queue('not-a-uuid')).status, 400);
});

test('DELETE /:id deletes a scheduled task without deleting its session', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'chat-schedules-del-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.db');
  await initializeDatabase();
  sessionsDb.createAppSession('sched-session', 'gjc', '/workspace/demo');
  const stored = new Map<string, Record<string, unknown>>([
    ['task-1', { id: 'task-1', owner: '1', sessionId: 'sched-session', state: 'scheduled' }],
  ]);
  const deletedAttachments: string[] = [];
  const schedules = createChatSchedules(async () => 'completed', {
    scheduleRequest: async (method, payload) => {
      if (method === 'delete') {
        const row = stored.get(String(payload.id));
        if (!row || row.owner !== String(payload.owner) || row.state === 'running') return false;
        stored.delete(String(payload.id));
        return true;
      }
      return null;
    },
    deleteAttachments: (scheduleId) => { deletedAttachments.push(scheduleId); },
  });
  const app = express();
  app.use(express.json(), (request, _response, next) => { (request as unknown as { user: unknown }).user = { id: 1 }; next(); }, schedules.router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const res = await fetch(`${baseUrl}/task-1`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true });
  assert.equal(stored.size, 0);
  assert.deepEqual(deletedAttachments, ['task-1']);
  assert.ok(sessionsDb.getSessionById('sched-session'), 'session must remain intact');
  const missing = await fetch(`${baseUrl}/task-1`, { method: 'DELETE' });
  assert.equal(missing.status, 409);
});

test('a claimed and finished schedule tells open browsers to re-read the queue', async () => {
  let changes = 0;
  let served = false;
  const scheduler = createChatSchedules(async () => 'completed', {
    scheduleRequest: (async (operation: string) => {
      if (operation === 'due') {
        if (served) return null;
        served = true;
        return { id: 'n-1', owner: '1', sessionId: 's-1', model: 'anthropic/claude-opus-5-6', effort: 'medium', prompt: 'go', mode: 'time', dueAt: now, attempt: 0 };
      }
      return true;
    }) as never,
    isSessionProcessing: () => false,
    isSessionAvailable: () => true,
    hasOwner: () => true,
    deleteAttachments: () => {},
    onChange: () => { changes += 1; },
  });
  scheduler.start();
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(changes, 2);
  } finally { scheduler.stop(); }
});
