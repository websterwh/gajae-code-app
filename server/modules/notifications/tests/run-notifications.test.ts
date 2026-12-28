import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  closeConnection, initializeDatabase, notificationChannelEndpointsDb, notificationPreferencesDb, sessionsDb, userDb,
} from '@/modules/database/index.js';
import { notifyRunStopped } from '@/modules/notifications/services/notification-orchestrator.service.js';
import { createRunNotifications } from '@/modules/notifications/services/run-notifications.service.js';
import { CHANNEL_WEB_PUSH, configureWebPushTransport } from '@/modules/notifications/services/web-push.service.js';
import type { NormalizedMessage } from '@/shared/types.js';

type Sent = { endpoint: string; code: string; body: string; at: number; startedAt?: number; urgency: string; topic?: string };

async function setup(t: TestContext, events = { actionRequired: true, stop: true, error: true }) {
  const previous = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'run-notifications-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  const userId = Number(userDb.createUser('run-user', 'hash').id);
  notificationPreferencesDb.updatePreferences(userId, { channels: { webPush: true }, events });
  for (const [name, features] of [['phone', ['run-progress', 'phone-wake']], ['laptop', []]] as const) {
    notificationChannelEndpointsDb.upsertEndpoint({
      userId, channel: CHANNEL_WEB_PUSH, endpointId: `https://push.example/${name}`,
      metadata: { keys: { p256dh: 'key', auth: 'auth' }, features }, enabled: true,
    });
  }
  const sent: Sent[] = [];
  configureWebPushTransport({
    async sendNotification({ endpoint }, raw, { urgency, topic }) {
      const { body, data } = JSON.parse(raw);
      sent.push({ endpoint: endpoint.split('/').at(-1)!, body, urgency, topic, code: data.code, at: data.at, startedAt: data.startedAt });
    },
  });
  // A real clock value keeps results of earlier tests in the past.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() + 60 * 60_000 });
  const notifications = createRunNotifications();
  t.after(async () => {
    notifications.stop();
    configureWebPushTransport(null);
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const sessionId = `session-${path.basename(directory)}`;
  sessionsDb.createAppSession(sessionId, 'gjc', '/workspace/demo');
  return {
    sent, userId, sessionId,
    emit: (event: Record<string, unknown>) =>
      notifications.observe({ sessionId, userId, provider: 'gjc', event: event as unknown as NormalizedMessage }),
    pass: async (ms: number) => {
      t.mock.timers.tick(ms);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    },
    codes: () => sent.map(({ endpoint, code }) => `${endpoint}:${code}`),
  };
}

test('a run shows a throttled status on the phone only, and renews it while nothing changes', async (t) => {
  const f = await setup(t);
  f.emit({ kind: 'thinking' });
  f.emit({ kind: 'tool_use', toolName: 'bash', displayText: 'Running tests' });
  await f.pass(3_999);
  assert.equal(f.sent.length, 0);
  await f.pass(1);
  assert.deepEqual(f.codes(), ['phone:run.progress']);
  assert.equal(f.sent[0]!.body, 'Running tests');
  assert.equal(f.sent[0]!.urgency, 'normal');
  assert.equal(f.sent[0]!.topic?.length, 32);
  assert.equal(f.sent[0]!.at - f.sent[0]!.startedAt!, 4_000);

  f.emit({ kind: 'tool_use', toolName: 'edit' });
  f.emit({ kind: 'tool_use', toolName: 'read' });
  await f.pass(29_999);
  assert.equal(f.sent.length, 1);
  await f.pass(1);
  assert.deepEqual(f.sent.map(({ body }) => body), ['Running tests', 'Reading files']);
  await f.pass(4 * 60_000 - 1);
  assert.equal(f.sent.length, 2);
  await f.pass(1);
  assert.equal(f.sent.length, 3);
});

test('a short run sends no status', async (t) => {
  const f = await setup(t);
  f.emit({ kind: 'thinking' });
  f.emit({ kind: 'complete', exitCode: 0 });
  await f.pass(60_000);
  assert.deepEqual(f.sent, []);
});

test('an unanswered approval alerts every device, pauses the status and gives way to it once answered', async (t) => {
  const f = await setup(t);
  f.emit({ kind: 'permission_request', requestId: 'quick', toolName: 'bash' });
  await f.pass(1_000);
  f.emit({ kind: 'permission_cancelled', requestId: 'quick' });
  await f.pass(3_000);
  assert.deepEqual(f.codes(), ['phone:run.progress'], 'an answer in an open window stays silent');

  f.emit({ kind: 'permission_request', requestId: 'slow', toolName: 'ask' });
  await f.pass(3_000);
  assert.deepEqual(f.codes().slice(1).sort(), ['laptop:permission.required', 'phone:permission.required']);
  assert.match(f.sent[1]!.body, /question for you/u);
  assert.equal(f.sent[1]!.urgency, 'high');
  await f.pass(10 * 60_000);
  assert.equal(f.sent.length, 3, 'no status covers the question');

  f.emit({ kind: 'permission_cancelled', requestId: 'slow' });
  await f.pass(0);
  assert.equal(f.codes().at(-1), 'phone:run.progress');
});

test('a reported result replaces the status', async (t) => {
  const f = await setup(t);
  f.emit({ kind: 'thinking' });
  await f.pass(4_000);
  f.emit({ kind: 'complete', exitCode: 0 });
  await notifyRunStopped({ userId: f.userId, provider: 'gjc', sessionId: f.sessionId } as never);
  await f.pass(60_000);
  assert.deepEqual(f.codes().sort(), ['laptop:run.stopped', 'phone:run.progress', 'phone:run.stopped']);
});

test('a quick queued turn gets its own result, but duplicate reports stay silent', async (t) => {
  const f = await setup(t);
  for (let turn = 0; turn < 2; turn++) {
    f.emit({ kind: 'thinking' });
    await f.pass(1000);
    f.emit({ kind: 'complete', exitCode: 0 });
    for (let report = 0; report < 2; report++) {
      await notifyRunStopped({ userId: f.userId, provider: 'gjc', sessionId: f.sessionId } as never);
    }
  }
  assert.equal(f.codes().filter((code) => code === 'phone:run.stopped').length, 2);
});

test('the status is removed when the result is switched off', async (t) => {
  const f = await setup(t, { actionRequired: true, stop: false, error: true });
  f.emit({ kind: 'thinking' });
  await f.pass(4_000);
  f.emit({ kind: 'complete', exitCode: 0 });
  await notifyRunStopped({ userId: f.userId, provider: 'gjc', sessionId: f.sessionId } as never);
  await f.pass(10_000);
  assert.deepEqual(f.codes(), ['phone:run.progress', 'phone:run.dismiss']);
});

test('a run that fails before its provider reports it still sends the failure', async (t) => {
  const f = await setup(t);
  f.emit({ kind: 'error', content: 'The session model could not be resolved.' });
  f.emit({ kind: 'complete', exitCode: 1 });
  await f.pass(10_000);
  assert.deepEqual(f.codes().sort(), ['laptop:run.failed', 'phone:run.failed']);
  assert.match(f.sent[0]!.body, /model could not be resolved/u);
});
