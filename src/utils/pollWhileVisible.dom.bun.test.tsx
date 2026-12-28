import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { act, cleanup, render, renderHook } from '@testing-library/react';

import { useProjectExports } from '../components/agent-sidebar/hooks/useProjectExports';
import { useSessionUsage } from '../components/agent-sidebar/hooks/useSessionUsage';
import { useElapsedSeconds } from '../components/chat/hooks/useElapsedSeconds';
import ScheduledMessageQueue from '../components/chat/view/ScheduledMessageQueue';
import { useResumeSignal } from '../hooks/useResumeSignal';

import { pollWhileVisible } from './pollWhileVisible';

type Shell = { GajaeMobile?: unknown };
type Interval = { callback: () => void; delay: number };

const original = {
  setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
  windowSetInterval: window.setInterval, windowClearInterval: window.clearInterval,
  fetch: globalThis.fetch, now: Date.now,
};
const intervals = new Map<number, Interval>();
let nextId = 1;
let now = 1_000_000;
let visibility: DocumentVisibilityState = 'visible';

const delays = () => [...intervals.values()].map(({ delay }) => delay);
const tick = (delay: number) => act(async () => {
  now += delay;
  for (const interval of [...intervals.values()]) if (interval.delay === delay) interval.callback();
});
const show = (next: DocumentVisibilityState) => act(async () => {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
});

beforeEach(() => {
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  Date.now = () => now;
  const set = ((callback: () => void, delay: number) => {
    intervals.set(nextId, { callback, delay });
    return nextId++;
  }) as unknown as typeof setInterval;
  const clear = ((id?: number) => { if (id !== undefined) intervals.delete(id); }) as unknown as typeof clearInterval;
  globalThis.setInterval = set;
  globalThis.clearInterval = clear;
  window.setInterval = set as unknown as typeof window.setInterval;
  window.clearInterval = clear as unknown as typeof window.clearInterval;
});

afterEach(() => {
  cleanup();
  assert.deepEqual(delays(), [], 'unmounting leaves no timer behind');
  globalThis.setInterval = original.setInterval;
  globalThis.clearInterval = original.clearInterval;
  window.setInterval = original.windowSetInterval;
  window.clearInterval = original.windowClearInterval;
  globalThis.fetch = original.fetch;
  Date.now = original.now;
  Reflect.deleteProperty(document, 'visibilityState');
  delete (window as Shell).GajaeMobile;
});

test('a hidden page has no timer, and only an overdue poll runs on return', async () => {
  const poll = mock.fn();
  const stop = pollWhileVisible(poll, 1_000);
  await tick(1_000);
  assert.equal(poll.mock.callCount(), 1);

  await show('hidden');
  assert.deepEqual(delays(), []);
  now += 400;
  await show('visible');
  assert.equal(poll.mock.callCount(), 1, 'not due yet');
  assert.deepEqual(delays(), [1_000]);

  await show('hidden');
  now += 5_000;
  await show('visible');
  assert.equal(poll.mock.callCount(), 2, 'one catch-up, not one per missed interval');

  stop();
  await show('hidden');
  await show('visible');
  assert.deepEqual(delays(), [], 'stopping also removes the visibility listener');
});

test('a poll started hidden waits for the page, and catch-up can be left to the caller', async () => {
  visibility = 'hidden';
  const poll = mock.fn();
  const stop = pollWhileVisible(poll, 1_000, { catchUp: false });
  assert.deepEqual(delays(), []);
  now += 5_000;
  await show('visible');
  assert.equal(poll.mock.callCount(), 0);
  await tick(1_000);
  assert.equal(poll.mock.callCount(), 1);
  stop();
});

test('the run clock stops while hidden and is right immediately on return', async () => {
  const startedAt = now;
  const view = renderHook(() => useElapsedSeconds(startedAt));
  await tick(1_000);
  assert.equal(view.result.current, 1);
  await show('hidden');
  assert.deepEqual(delays(), []);
  now += 90_000;
  await show('visible');
  assert.equal(view.result.current, 91);
});

test('exports, usage and the scheduled queue make no request while hidden and refresh once on return', async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (input) => {
    requests.push(String(input));
    return Response.json({ data: [], items: [], next: null });
  }) as typeof fetch;
  renderHook(() => useProjectExports('project', 'session'));
  renderHook(() => useSessionUsage('session', true));
  render(<ScheduledMessageQueue sessionId="session" />);
  await act(async () => {});
  assert.equal(requests.length, 3);

  await show('hidden');
  // Ordinary browsers keep only the wake detector of the resume signal.
  assert.deepEqual(delays(), [15_000]);
  now += 40_000;
  requests.length = 0;
  await show('visible');
  assert.deepEqual(requests.map((url) => url.replace(/\?.*/u, '')).sort(),
    ['/api/chat-schedules', '/api/projects/project/exports', '/api/stats/sessions/session']);
});

test('the Android app does not treat a network change or a doze as a return while hidden', async () => {
  (window as Shell).GajaeMobile = {};
  const resumed = mock.fn();
  renderHook(() => useResumeSignal(resumed));
  await show('hidden');
  assert.deepEqual(delays(), [], 'no heartbeat keeps waking the phone');
  window.dispatchEvent(new Event('online'));
  now += 3_600_000;
  assert.equal(resumed.mock.callCount(), 0);
  await show('visible');
  assert.equal(resumed.mock.callCount(), 1);
  window.dispatchEvent(new Event('online'));
  assert.equal(resumed.mock.callCount(), 2);
  now += 120_000;
  await tick(15_000);
  assert.equal(resumed.mock.callCount(), 3, 'a visible page still notices a sleep');
});

test('an ordinary browser still resumes hidden on network return and after a sleep', async () => {
  const resumed = mock.fn();
  renderHook(() => useResumeSignal(resumed));
  await show('hidden');
  window.dispatchEvent(new Event('online'));
  assert.equal(resumed.mock.callCount(), 1);
  now += 120_000;
  await tick(15_000);
  assert.equal(resumed.mock.callCount(), 2);
});
