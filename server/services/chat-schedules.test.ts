import assert from 'node:assert/strict';
import test from 'node:test';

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
