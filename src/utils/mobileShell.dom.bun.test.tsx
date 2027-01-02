import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import { useWebPush } from '../hooks/useWebPush';

import { downloadBlob } from './download';
import { isMobileShell, listenForMobileNavigation } from './mobileShell';

type Request = { id: number; op: string; [field: string]: unknown };

const SUBSCRIPTION = { endpoint: 'https://push.example/android', keys: { p256dh: 'p', auth: 'a' }, features: ['run-progress'] };
const scope = window as Window & { GajaeMobile?: unknown };
const originalFetch = globalThis.fetch;
let requests: Request[];
let answers: Record<string, (request: Request) => unknown>;
let emit: (message: unknown) => void;

beforeEach(() => {
  requests = [];
  answers = {};
  let listener: (event: { data: string }) => void = () => {};
  emit = (message) => listener({ data: JSON.stringify(message) });
  scope.GajaeMobile = {
    addEventListener: (_type: string, next: typeof listener) => { listener = next; },
    postMessage: (raw: string) => {
      const request = JSON.parse(raw) as Request;
      requests.push(request);
      queueMicrotask(() => {
        try {
          emit({ id: request.id, value: answers[request.op]?.(request) ?? null });
        } catch (error) {
          emit({ id: request.id, error: (error as Error).message });
        }
      });
    },
  };
});

afterEach(() => {
  cleanup();
  delete scope.GajaeMobile;
  globalThis.fetch = originalFetch;
});

test('a notification opens its session on a cold start and while running', async () => {
  answers.hello = () => ({ sessionId: 'cold' });
  const opened: unknown[] = [];
  const stop = listenForMobileNavigation((sessionId) => opened.push(sessionId));
  await waitFor(() => assert.deepEqual(opened, ['cold']));
  emit({ event: 'navigate', sessionId: 'warm' });
  assert.deepEqual(opened, ['cold', 'warm']);
  stop();
  emit({ event: 'navigate', sessionId: 'late' });
  assert.deepEqual(opened, ['cold', 'warm']);
});

test('the page Android discarded is reopened unless a notification opened the app', async () => {
  const opened: unknown[] = [];
  const listen = () => listenForMobileNavigation((id) => opened.push(id), (path) => opened.push(path));
  answers.hello = () => ({ sessionId: null, path: '/session/one' });
  listen();
  await waitFor(() => assert.deepEqual(opened, ['/session/one']));
  answers.hello = () => ({ sessionId: 'tapped', path: '/session/one' });
  listen();
  await waitFor(() => assert.deepEqual(opened, ['/session/one', 'tapped']));
});

test('an image from the phone keyboard is pasted into the focused field', async () => {
  answers.hello = () => ({ sessionId: null });
  const stop = listenForMobileNavigation(() => {});
  const field = document.body.appendChild(document.createElement('textarea'));
  field.dataset.composerRoot = '';
  const pasted: File[] = [];
  field.addEventListener('paste', (event) => {
    pasted.push(...Array.from(event.clipboardData!.items).map((item) => item.getAsFile()!));
  });
  field.focus();
  const image = { event: 'paste.image', capture: 'one', name: 'pasted-image.png', mime: 'image/png', data: btoa('\x89PNG') };
  emit({ event: 'paste.begin', capture: 'one' });
  emit(image);
  emit({ event: 'paste.begin', capture: 'two' });
  field.remove();
  const other = document.body.appendChild(document.createElement('textarea'));
  other.dataset.composerRoot = '';
  other.addEventListener('paste', () => assert.fail('image followed focus to another chat'));
  other.focus();
  emit({ ...image, capture: 'two' });
  other.remove();
  stop();

  assert.equal(pasted.length, 1);
  assert.deepEqual([pasted[0]!.name, pasted[0]!.type], ['pasted-image.png', 'image/png']);
  assert.deepEqual([...new Uint8Array(await pasted[0]!.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
});

test('a large download reaches the phone complete and in order', async () => {
  const chunks: string[] = [];
  answers['download.begin'] = () => 'content://downloads/1';
  answers['download.chunk'] = (request) => { chunks.push(atob(request.data as string)); };
  const bytes = Uint8Array.from({ length: 900_000 }, (_, index) => index % 251);

  await downloadBlob(new Blob([bytes], { type: 'text/html' }), 'export.html');

  assert.equal(requests[0]!.name, 'export.html');
  assert.ok(chunks.length > 1);
  assert.deepEqual(Uint8Array.from(chunks.join(''), (value) => value.charCodeAt(0)), bytes);
  assert.equal(requests.at(-1)!.complete, true);
});

test('a failed chunk discards the partial file and reports the failure', async () => {
  answers['download.begin'] = () => 'content://downloads/1';
  answers['download.chunk'] = () => { throw new Error('disk full'); };
  await assert.rejects(downloadBlob(new Blob(['x']), 'x.txt'), /disk full/u);
  assert.equal(requests.at(-1)!.op, 'download.end');
  assert.equal(requests.at(-1)!.complete, false);
});

test('push subscribes through the phone and stores it on the server', async () => {
  const stored: unknown[] = [];
  answers['push.subscribe'] = () => SUBSCRIPTION;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/public-key')) return Response.json({ publicKey: 'server-key' });
    stored.push([init?.method, JSON.parse(String(init?.body))]);
    return Response.json({ success: true });
  }) as typeof fetch;

  assert.equal(isMobileShell(), true);
  const { result } = renderHook(() => useWebPush());
  assert.equal(result.current.supported, true);
  await act(async () => { await result.current.subscribe(); });
  assert.equal(result.current.error, null);
  assert.equal(result.current.subscribed, true);
  assert.equal(requests.find(({ op }) => op === 'push.subscribe')!.publicKey, 'server-key');
  assert.deepEqual((stored[0] as [string, { subscription: unknown }])[1].subscription, SUBSCRIPTION);
  const body = (stored[0] as [string, Record<string, unknown>])[1];
  assert.deepEqual(body.features, SUBSCRIPTION.features);
  assert.equal('refresh' in body, false);

  answers['push.current'] = () => SUBSCRIPTION;
  await act(async () => { await result.current.unsubscribe(); });
  assert.deepEqual(stored[1], ['DELETE', { endpoint: SUBSCRIPTION.endpoint }]);
  assert.equal(requests.at(-1)!.op, 'push.unsubscribe');
  assert.equal(result.current.subscribed, false);
});

test('refusing the Android permission is reported as denied', async () => {
  answers['push.subscribe'] = () => { throw new Error('notifications-denied'); };
  globalThis.fetch = (async () => Response.json({ publicKey: 'server-key' })) as typeof fetch;
  const { result } = renderHook(() => useWebPush());
  await act(async () => { await result.current.subscribe(); });
  assert.equal(result.current.subscribed, false);
  assert.equal(result.current.permission, 'denied');
});
