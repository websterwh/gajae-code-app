import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ScheduledMessageQueue from './ScheduledMessageQueue';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

const quotaTask = {
  id: 'quota-task', sessionId: 'session-a', prompt: 'Follow up after quota',
  model: 'anthropic/claude-sonnet-5', mode: 'quota', dueAt: Date.now() + 3_600_000,
  intervalMs: null, state: 'scheduled',
};
const timeTask = {
  id: 'time-task', sessionId: 'session-a', prompt: 'Send tomorrow',
  model: 'openai-codex/gpt', mode: 'time', dueAt: Date.now() + 86_400_000,
  intervalMs: null, state: 'scheduled',
};

test('server-persisted quota and timed sends appear as queued cards in the matching session', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input) => {
    calls.push(String(input));
    return new Response(JSON.stringify({
      items: [quotaTask, timeTask, { ...quotaTask, id: 'other', sessionId: 'session-b' }, { ...quotaTask, id: 'complete', state: 'completed' }],
      next: null,
    }), { status: 200 });
  }) as typeof fetch;
  render(<ScheduledMessageQueue sessionId="session-a" />);
  await waitFor(() => assert.ok(screen.getByText('Follow up after quota')));
  assert.ok(screen.getByText('Send tomorrow'));
  assert.ok(screen.getByText(/When model quota resets/u));
  assert.ok(screen.getByText(/At /u));
  assert.equal(screen.queryByText('other'), null);
  assert.equal(screen.getAllByText('Queued').length, 2);
  assert.ok(calls.some(url => url.includes('/api/chat-schedules?after=')));
});

test('cancel delegates to the native schedule API and removes the queued card', async () => {
  const requests: { path: string; method: string | undefined }[] = [];
  let active = true;
  globalThis.fetch = (async (input, init) => {
    requests.push({ path: String(input), method: init?.method });
    if (init?.method === 'POST') { active = false; return new Response(JSON.stringify({ success: true }), { status: 200 }); }
    return new Response(JSON.stringify({ items: active ? [quotaTask] : [], next: null }), { status: 200 });
  }) as typeof fetch;
  render(<ScheduledMessageQueue sessionId="session-a" />);
  await waitFor(() => assert.ok(screen.getByText('Follow up after quota')));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel scheduled message' }));
  await waitFor(() => assert.equal(screen.queryByText('Follow up after quota'), null));
  assert.ok(requests.some(request => request.path.endsWith('/api/chat-schedules/quota-task/cancel') && request.method === 'POST'));
});

test('refresh after a new schedule and switching sessions reflects native storage, not the local immediate queue', async () => {
  let current = [quotaTask];
  globalThis.fetch = (async () => new Response(JSON.stringify({ items: current, next: null }), { status: 200 })) as typeof fetch;
  const view = render(<ScheduledMessageQueue sessionId="session-a" refreshKey={0} />);
  await waitFor(() => assert.ok(screen.getByText('Follow up after quota')));
  current = [quotaTask, timeTask];
  view.rerender(<ScheduledMessageQueue sessionId="session-a" refreshKey={1} />);
  await waitFor(() => assert.ok(screen.getByText('Send tomorrow')));
  view.rerender(<ScheduledMessageQueue sessionId="session-b" refreshKey={1} />);
  await waitFor(() => assert.equal(screen.queryByText('Follow up after quota'), null));
  assert.equal(screen.queryByText('Send tomorrow'), null);
});

test('completed schedules disappear and paused schedules offer resume controls', async () => {
  globalThis.fetch = (async (input, init) => {
    if (String(input).endsWith('/resume') && init?.method === 'POST') return new Response(JSON.stringify({ success: true }), { status: 200 });
    return new Response(JSON.stringify({ items: [{ ...quotaTask, state: 'completed' }, { ...timeTask, state: 'paused' }], next: null }), { status: 200 });
  }) as typeof fetch;
  render(<ScheduledMessageQueue sessionId="session-a" />);
  await waitFor(() => assert.ok(screen.getByText('Send tomorrow')));
  assert.equal(screen.queryByText('Follow up after quota'), null);
  assert.ok(screen.getByRole('button', { name: 'Resume scheduled message' }));
});
