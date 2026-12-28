import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { notifyServerQueueChanged } from '../utils/queuedMessageSync';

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

test('a follow-up queued from the composer waits for the current turn to end', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    items: [{ ...quotaTask, id: 'idle-task', mode: 'idle', prompt: 'Queued follow-up', dueAt: Date.now() }],
    next: null,
  }), { status: 200 })) as typeof fetch;
  render(<ScheduledMessageQueue sessionId="session-a" />);
  await waitFor(() => assert.ok(screen.getByText('Queued follow-up')));
  assert.ok(screen.getByText(/After the current turn ends/u));
  assert.equal(screen.getAllByText('Queued').length, 1);
});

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

test('editing a scheduled message saves the new prompt through the native schedule API', async () => {
  const requests: { path: string; method: string | undefined; body: unknown }[] = [];
  globalThis.fetch = (async (input, init) => {
    requests.push({ path: String(input), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (init?.method === 'PATCH') return new Response(JSON.stringify({ success: true }), { status: 200 });
    if (String(input).endsWith('/api/chat-schedules/time-task')) return new Response(JSON.stringify(timeTask), { status: 200 });
    return new Response(JSON.stringify({ items: [timeTask], next: null }), { status: 200 });
  }) as typeof fetch;
  render(<ScheduledMessageQueue sessionId="session-a" />);
  await waitFor(() => assert.ok(screen.getByText('Send tomorrow')));
  fireEvent.click(screen.getByRole('button', { name: 'Edit scheduled message' }));
  const field = await waitFor(() => screen.getByRole('textbox', { name: 'Edit scheduled message' }));
  fireEvent.change(field, { target: { value: 'Send tomorrow, but earlier' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => assert.ok(screen.getByText('Send tomorrow, but earlier')));
  assert.ok(requests.some(request => request.path.endsWith('/api/chat-schedules/time-task')
    && request.method === 'PATCH'
    && JSON.stringify(request.body) === JSON.stringify({ prompt: 'Send tomorrow, but earlier' })));
});

test('long prompts stay clamped until the user asks for the rest', async () => {
  const longPrompt = 'Start the release check '.repeat(12).trim();
  globalThis.fetch = (async (input) => {
    if (String(input).endsWith('/api/chat-schedules/time-task')) {
      return new Response(JSON.stringify({ ...timeTask, prompt: longPrompt }), { status: 200 });
    }
    // The list only carries the first 240 characters of a prompt.
    return new Response(JSON.stringify({ items: [{ ...timeTask, prompt: longPrompt.slice(0, 240) }], next: null }), { status: 200 });
  }) as typeof fetch;
  const view = render(<ScheduledMessageQueue sessionId="session-a" />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'See more' })));
  const paragraph = view.container.querySelector('p');
  assert.ok(paragraph?.className.includes('line-clamp-2'));
  fireEvent.click(screen.getByRole('button', { name: 'See more' }));
  assert.ok(screen.getByRole('button', { name: 'See less' }));
  assert.doesNotMatch(view.container.querySelector('p')?.className ?? '', /line-clamp-2/u);
  await waitFor(() => assert.equal(view.container.querySelector('p')?.textContent, longPrompt));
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

test('editing a server-queued idle message cancels it on the server and sends it back to the composer', async () => {
  const idleTask = {
    ...quotaTask, id: 'idle-edit', mode: 'idle', prompt: 'Follow up with attachment',
    images: [{ name: 'notes.md', path: '/assets/notes.md', size: 12, mimeType: 'text/markdown' }],
  };
  const requests: { path: string; method: string | undefined }[] = [];
  const edited: Array<{ id: string; prompt: string; images?: unknown[] }> = [];
  let active = true;
  globalThis.fetch = (async (input, init) => {
    requests.push({ path: String(input), method: init?.method });
    if (String(input).endsWith('/api/chat-schedules/idle-edit/cancel') && init?.method === 'POST') {
      active = false;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (String(input).endsWith('/api/chat-schedules/idle-edit')) {
      return new Response(JSON.stringify(idleTask), { status: 200 });
    }
    return new Response(JSON.stringify({ items: active ? [idleTask] : [], next: null }), { status: 200 });
  }) as typeof fetch;
  render(<ScheduledMessageQueue sessionId="session-a" onEditQueuedMessage={(item) => { edited.push(item); }} />);
  await waitFor(() => assert.ok(screen.getByText('Follow up with attachment')));
  assert.ok(screen.getByText('1 attachment'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit scheduled message' }));
  await waitFor(() => assert.equal(edited.length, 1));
  assert.equal(edited[0].prompt, 'Follow up with attachment');
  assert.equal(edited[0].images?.length, 1);
  assert.equal(screen.queryByText('Follow up with attachment'), null);
  assert.ok(requests.some(request => request.path.endsWith('/api/chat-schedules/idle-edit/cancel') && request.method === 'POST'));
});

test('idle queued follow-ups disappear once running while timed schedules still show Sending', async () => {
  let idleState: 'scheduled' | 'running' = 'scheduled';
  globalThis.fetch = (async () => new Response(JSON.stringify({
    items: [
      { ...quotaTask, id: 'idle-run', mode: 'idle', prompt: 'Queued follow-up', state: idleState },
      { ...timeTask, id: 'timed-run', prompt: 'Timed schedule', state: 'running' },
    ],
    next: null,
  }), { status: 200 })) as typeof fetch;
  const view = render(<ScheduledMessageQueue sessionId="session-a" isLoading={false} />);
  await waitFor(() => assert.ok(screen.getByText('Queued follow-up')));
  assert.ok(screen.getByText('Timed schedule'));
  assert.ok(screen.getByText('Sending'));
  idleState = 'running';
  view.rerender(<ScheduledMessageQueue sessionId="session-a" isLoading />);
  await waitFor(() => assert.equal(screen.queryByText('Queued follow-up'), null));
  assert.ok(screen.getByText('Timed schedule'));
  assert.ok(screen.getByText('Sending'));
});

test('accepted server-queued follow-up appears immediately before the refresh fetch resolves', async () => {
  let resolveRefresh: ((value: Response) => void) | undefined;
  let calls = 0;
  globalThis.fetch = (() => {
    calls += 1;
    if (calls === 1) return Promise.resolve(new Response(JSON.stringify({ items: [], next: null }), { status: 200 }));
    return new Promise<Response>((resolve) => { resolveRefresh = resolve; });
  }) as typeof fetch;
  render(<ScheduledMessageQueue sessionId="session-a" />);
  await waitFor(() => assert.equal(calls, 1));
  const accepted = { ...quotaTask, id: 'idle-instant', mode: 'idle', prompt: 'Zero-flicker follow-up', state: 'scheduled' };
  notifyServerQueueChanged(accepted);
  await waitFor(() => assert.ok(screen.getByText('Zero-flicker follow-up')));
  if (resolveRefresh) resolveRefresh(new Response(JSON.stringify({ items: [accepted], next: null }), { status: 200 }));
  await waitFor(() => assert.ok(screen.getByText('Zero-flicker follow-up')));
});
