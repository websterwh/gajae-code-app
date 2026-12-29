import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';

import { AuthProvider } from '../components/auth/context/AuthContext';
import { writeQueuedMessages } from '../components/chat/utils/chatStorage';
import { beginComposerOperation } from '../shared/composerFreeze';

import { useWebSocket, WebSocketProvider } from './WebSocketContext';

const originalSocket = globalThis.WebSocket;
const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
let visibility: DocumentVisibilityState = 'visible';
const sockets: TestSocket[] = [];
class TestSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror = null;
  sent: string[] = [];
  failing = false;
  constructor() { sockets.push(this); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000, reason: '' }); }
  send(value: string) {
    if (this.failing) throw new Error('Socket closed during send');
    this.sent.push(value);
  }
}
afterEach(() => {
  cleanup();
  globalThis.WebSocket = originalSocket;
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
  delete (window as { GajaeMobile?: unknown }).GajaeMobile;
  Reflect.deleteProperty(document, 'visibilityState');
  visibility = 'visible';
  sockets.length = 0;
});

test('send reports whether the current socket accepted the frame', async () => {
  globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
  globalThis.fetch = async () => new Response(JSON.stringify({ user: { id: 'owner', username: 'owner' } }));
  const view = renderHook(useWebSocket, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(AuthProvider, null, createElement(WebSocketProvider, null, children)),
  });
  await waitFor(() => assert.equal(sockets.length, 1));
  const frame = { type: 'chat.send', sessionId: 'a', content: 'draft' };
  assert.equal(view.result.current.sendMessage(frame), false);
  act(() => { sockets[0].readyState = 1; sockets[0].onopen?.(); });
  assert.equal(view.result.current.sendMessage(frame), true);
  assert.deepEqual(sockets[0].sent.map((value) => JSON.parse(value)), [frame]);
  sockets[0].failing = true;
  assert.equal(view.result.current.sendMessage(frame), false);
});

test('a job failure reaches its subscriber even before the subscription is confirmed', async () => {
  // A rejected subscribe has no subscription id to match on. Dropping it left
  // the job panel spinning with nothing to explain why.
  globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
  globalThis.fetch = async () => new Response(JSON.stringify({ user: { id: 'owner', username: 'owner' } }));
  const view = renderHook(useWebSocket, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(AuthProvider, null, createElement(WebSocketProvider, null, children)),
  });
  await waitFor(() => assert.equal(sockets.length, 1));
  act(() => { sockets[0].readyState = 1; sockets[0].onopen?.(); });

  const errors: string[] = [];
  act(() => {
    view.result.current.registerJobSubscription({
      jobId: 'job-a',
      getCursor: () => 0,
      onSubscribed: () => {},
      applyReplayChunk: () => true,
      applyLiveEvent: () => true,
      onError: (code) => { errors.push(code); },
    });
  });

  act(() => {
    sockets[0].onmessage?.({ data: JSON.stringify({ protocolVersion: 1, kind: 'gjc_job_error', code: 'authority_unavailable', retryable: true, message: 'authority_unavailable', jobId: 'job-a' }) });
  });
  assert.deepEqual(errors, ['authority_unavailable']);

  act(() => {
    sockets[0].onmessage?.({ data: JSON.stringify({ protocolVersion: 1, kind: 'gjc_job_error', code: 'not_found', retryable: false, message: 'not_found', jobId: 'other-job' }) });
  });
  assert.deepEqual(errors, ['authority_unavailable'], 'another job\u2019s failure is not this subscriber\u2019s');
});

function mountHidden(shell: boolean, phone?: { features: string[]; refresh: boolean; disabled?: string }) {
  globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
  const registrations: unknown[] = [];
  const subscription = { endpoint: 'https://push.example/phone', keys: { p256dh: 'p', auth: 'a' }, features: phone?.features };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/web-push/subscriptions')) {
      registrations.push([init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ success: phone?.refresh }, { status: phone?.refresh ? 200 : 404 });
    }
    if (String(input).endsWith('/notification-preferences')) {
      const enabled = (key: string) => phone?.disabled !== key;
      return Response.json({ success: true, preferences: { channels: { webPush: enabled('webPush') },
        events: { actionRequired: enabled('actionRequired'), stop: enabled('stop'), error: enabled('error') } } });
    }
    return Response.json({ user: { id: 'owner', username: 'owner' } });
  }) as typeof fetch;
  let receive: (event: { data: string }) => void;
  if (shell) (window as { GajaeMobile?: unknown }).GajaeMobile = {
    addEventListener: (_type: string, listener: typeof receive) => { receive = listener; },
    postMessage: (raw: string) => {
      const { id, op } = JSON.parse(raw);
      receive({ data: JSON.stringify({ id, value: phone && op === 'push.current' ? subscription : null }) });
    },
  };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  // Reconnect timers are held so the test sees their delays and decides when they fire.
  const pending = new Map<number, { callback: () => void; delay: number }>();
  let id = 1_000_000;
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay === undefined || delay < 3_000) return originalSetTimeout(callback, delay, ...rest);
    pending.set(++id, { callback, delay });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer?: number) => {
    if (typeof timer === 'number' && pending.delete(timer)) return;
    originalClearTimeout(timer);
  }) as typeof clearTimeout;
  let renders = 0;
  const events: string[] = [];
  const view = renderHook(() => { renders += 1; return useWebSocket(); }, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(AuthProvider, null, createElement(WebSocketProvider, null, children)),
  });
  view.result.current.subscribe((event) => { events.push(String(event.kind)); });
  const open = () => act(() => { const socket = sockets.at(-1)!; socket.readyState = 1; socket.onopen?.(); });
  const dropped = () => {
    act(() => { sockets.at(-1)!.close(); });
    const timer = [...pending.values()].find(({ delay }) => delay <= 60_000 && delay % 3_000 === 0);
    assert.ok(timer);
    return timer.delay;
  };
  const retry = () => act(() => {
    const due = [...pending];
    pending.clear();
    due.forEach(([, { callback }]) => callback());
  });
  const fire = (ms: number) => act(async () => {
    const entry = [...pending].find(([, timer]) => timer.delay === ms);
    assert.ok(entry);
    pending.delete(entry[0]);
    entry[1].callback();
  });
  return { view, events, open, dropped, retry, fire, registrations, subscription, renders: () => renders };
}

function changeVisibility(next: DocumentVisibilityState) {
  visibility = next;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

test('Android refreshes once and hands off to push only after local work clears, then catches up', async () => {
  const page = mountHidden(true, { features: ['run-progress'], refresh: true });
  await waitFor(() => assert.equal(page.registrations.length, 1));
  const [, registration] = page.registrations[0] as [string, { label: string }];
  assert.ok(registration.label);
  assert.deepEqual(page.registrations, [['POST', { label: registration.label, features: ['run-progress'], subscription: page.subscription, refresh: true }]]);
  page.open();
  changeVisibility('hidden');
  const finish = beginComposerOperation('voice')!;
  try {
    await page.fire(120_000);
    assert.equal(page.view.result.current.isConnected, true);
  } finally { finish(); }
  writeQueuedMessages('offscreen', [{ content: 'next' }]);
  try {
    await page.fire(30_000);
    assert.equal(page.view.result.current.isConnected, true);
  } finally { writeQueuedMessages('offscreen', []); }
  await page.fire(30_000);
  assert.equal(sockets[0].readyState, 3);
  assert.equal(page.view.result.current.ws, null);
  act(() => { window.dispatchEvent(new Event('online')); });
  page.retry();
  assert.equal(sockets.length, 1);
  changeVisibility('visible');
  assert.equal(sockets.length, 2);
  page.open();
  assert.deepEqual(page.events, ['websocket_reconnected']);
  assert.equal(page.registrations.length, 1);
});

for (const missing of ['refresh', 'run-progress', 'webPush', 'actionRequired', 'stop', 'error']) {
  test(`Android stays connected without ${missing}`, async () => {
    const page = mountHidden(true, { features: missing === 'run-progress' ? [] : ['run-progress'], refresh: missing !== 'refresh', disabled: missing });
    await waitFor(() => assert.equal(page.registrations.length, 1));
    page.open();
    changeVisibility('hidden');
    await page.fire(120_000);
    assert.equal(page.view.result.current.isConnected, true);
  });
}

test('a late preference response cannot close a socket in a new hidden interval', async () => {
  const page = mountHidden(true, { features: ['run-progress'], refresh: true });
  await waitFor(() => assert.equal(page.registrations.length, 1));
  page.open();
  let respond!: (response: Response) => void;
  globalThis.fetch = (() => new Promise<Response>(resolve => { respond = resolve; })) as typeof fetch;
  changeVisibility('hidden');
  await page.fire(120_000);
  changeVisibility('visible');
  changeVisibility('hidden');
  await act(async () => {
    respond(Response.json({ success: true, preferences: {
      channels: { webPush: true }, events: { actionRequired: true, stop: true, error: true },
    } }));
  });
  assert.equal(page.view.result.current.isConnected, true);
});

test('the Android app spreads out reconnects while hidden and reconnects at once when visible', async () => {
  const page = mountHidden(true);
  await waitFor(() => assert.equal(sockets.length, 1));
  page.open();
  visibility = 'hidden';
  assert.equal(sockets[0].readyState, 1, 'a healthy hidden socket stays open');

  const delays: number[] = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    delays.push(page.dropped());
    page.retry();
  }
  assert.deepEqual(delays, [3_000, 6_000, 12_000, 24_000, 48_000, 60_000]);

  page.dropped();
  const before = sockets.length;
  visibility = 'visible';
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(sockets.length, before + 1);
  page.open();
  assert.deepEqual(page.events, ['websocket_reconnected']);
  assert.equal(page.dropped(), 3_000, 'a successful connection starts over');
});

test('the Android app reconnects a hidden page as soon as the network returns', async () => {
  const page = mountHidden(true);
  await waitFor(() => assert.equal(sockets.length, 1));
  page.open();
  visibility = 'hidden';
  page.dropped();
  act(() => { window.dispatchEvent(new Event('online')); });
  assert.equal(sockets.length, 2);
  act(() => { window.dispatchEvent(new Event('online')); });
  assert.equal(sockets.length, 2, 'a connection in progress is left alone');
});

test('an ordinary browser keeps the three second reconnect while hidden', async () => {
  const page = mountHidden(false);
  await waitFor(() => assert.equal(sockets.length, 1));
  page.open();
  visibility = 'hidden';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.equal(page.dropped(), 3_000);
    page.retry();
  }
});

test('a streamed frame reaches subscribers without rendering every socket consumer', async () => {
  const page = mountHidden(false);
  await waitFor(() => assert.equal(sockets.length, 1));
  page.open();
  const before = page.renders();
  act(() => { sockets[0].onmessage?.({ data: JSON.stringify({ kind: 'stream_delta', sessionId: 'a', content: 'hi' }) }); });
  assert.deepEqual(page.events, ['stream_delta']);
  assert.equal(page.renders(), before);
});

test('a handshake that hangs is abandoned so that the next attempt can run', async () => {
  const page = mountHidden(false);
  await waitFor(() => assert.equal(sockets.length, 1));
  await page.fire(10_000);
  assert.equal(sockets[0].readyState, 3);
  await page.fire(3_000);
  assert.equal(sockets.length, 2);
  page.open();
  page.retry();
  assert.equal(sockets[1].readyState, 1, 'an opened socket is no longer timed');
});

test('a refused send reconnects without waiting out the delay', async () => {
  const page = mountHidden(false);
  await waitFor(() => assert.equal(sockets.length, 1));
  page.open();
  page.dropped();
  act(() => { assert.equal(page.view.result.current.sendMessage({ type: 'chat.send' }), false); });
  assert.equal(sockets.length, 2);
  act(() => { assert.equal(page.view.result.current.sendMessage({ type: 'chat.send' }), false); });
  assert.equal(sockets.length, 2, 'a connection in progress is left alone');
});
