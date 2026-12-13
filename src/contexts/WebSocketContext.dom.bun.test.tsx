import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';

import { AuthProvider } from '../components/auth/context/AuthContext';

import { ServerDrainingOverlay, useWebSocket, WebSocketProvider } from './WebSocketContext';

const originalSocket = globalThis.WebSocket;
const originalFetch = globalThis.fetch;
const sockets: TestSocket[] = [];
class TestSocket {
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

test('graceful drain retries after downtime and restores the authenticated connection', async () => {
  globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
  let available = true;
  let checks = 0;
  globalThis.fetch = async () => {
    checks++;
    return available ? new Response(JSON.stringify({ user: { id: 'owner', username: 'owner' } })) : new Response('', { status: 503 });
  };
  const view = renderHook(useWebSocket, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(AuthProvider, null, createElement(WebSocketProvider, null, children)),
  });
  await waitFor(() => assert.equal(sockets.length, 1));
  act(() => { sockets[0].readyState = 1; sockets[0].onopen?.(); });
  available = false;
  act(() => { sockets[0].readyState = 3; sockets[0].onclose?.({ code: 1001, reason: 'server-draining' }); });
  assert.equal(view.result.current.isServerDraining, true);
  assert.equal(view.result.current.isConnected, false);
  await waitFor(() => assert.ok(checks >= 2), { timeout: 2500 });
  assert.equal(sockets.length, 1);
  available = true;
  await waitFor(() => assert.equal(sockets.length, 2), { timeout: 4000 });
  act(() => { sockets[1].readyState = 1; sockets[1].onopen?.(); });
  assert.equal(view.result.current.isConnected, true);
  assert.equal(view.result.current.isServerDraining, false);
  assert.equal(view.result.current.latestMessage?.kind, 'websocket_reconnected');
});

test('restart overlay exposes a right-click Reload command and dismisses the menu with Escape', () => {
  render(<ServerDrainingOverlay isServerDraining />);
  const overlay = screen.getByRole('alertdialog');
  fireEvent.contextMenu(overlay, { clientX: 42, clientY: 54 });
  assert.equal(screen.getByRole('menuitem', { name: 'Reload' }).textContent, 'Reload');
  fireEvent.keyDown(overlay, { key: 'Escape' });
  assert.equal(screen.queryByRole('menu'), null);
});
