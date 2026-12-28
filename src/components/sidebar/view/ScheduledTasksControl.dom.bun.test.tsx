import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ScheduledTasksControl from './ScheduledTasksControl';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

test('ScheduledTasksControl excludes idle queued messages, shows repeating and quota tasks, and deletes entries', async () => {
  const requests: Array<{ url: string; method: string }> = [];
  const tasks = [
    { id: 'idle-1', sessionId: 's1', model: '', prompt: 'Queued follow-up', mode: 'idle', dueAt: 1700000000000, state: 'scheduled', intervalMs: null, lastOutcome: null, attempt: 0 },
    { id: 'time-1', sessionId: 's1', model: 'google/gemini', prompt: 'Hourly check', mode: 'time', dueAt: 1700000060000, state: 'scheduled', intervalMs: 3_600_000, lastOutcome: null, attempt: 0 },
    { id: 'quota-1', sessionId: 's2', model: 'anthropic/claude', prompt: 'Resume on quota', mode: 'quota', dueAt: 1700000120000, state: 'completed', intervalMs: null, lastOutcome: 'completed', attempt: 1 },
  ];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    requests.push({ url, method });
    if (method === 'DELETE') return new Response(JSON.stringify({ success: true }), { status: 200 });
    return new Response(JSON.stringify({ items: tasks, next: null }), { status: 200 });
  }) as typeof fetch;

  render(<ScheduledTasksControl />);
  fireEvent.click(screen.getByRole('button', { name: /Scheduled tasks/i }));

  await waitFor(() => assert.ok(screen.getByText('Hourly check')));
  assert.ok(screen.getByText('Resume on quota'));
  assert.ok(screen.getByText('When model quota resets'));
  assert.ok(screen.getByText('Repeats every hour'));
  assert.equal(screen.queryByText('Queued follow-up'), null);

  const deleteButtons = screen.getAllByRole('button', { name: 'Delete' });
  assert.equal(deleteButtons.length, 2);
  fireEvent.click(deleteButtons[1]!);

  await waitFor(() => assert.equal(screen.queryByText('Resume on quota'), null));
  assert.ok(requests.some(r => r.method === 'DELETE' && r.url.endsWith('/api/chat-schedules/quota-1')));
});
