import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import type { ReactNode } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';

import english from '../../../i18n/locales/en/chat.json';
import { resetComposerFreezeForTests } from '../../../shared/composerFreeze';

import { useVoiceInput } from './useVoiceInput';

type Request = { id: number; op: string; capture: string };

class FakeTrack extends EventTarget {
  stops = 0;
  stop() { this.stops += 1; }
}

class FakeContext {
  static all: FakeContext[] = [];
  static track: FakeTrack;
  currentTime = 1;
  closed = false;
  played: Array<{ at: number; samples: number[] }> = [];
  sampleRate: number;
  destination = {};
  constructor(options?: { sampleRate?: number }) {
    this.sampleRate = options?.sampleRate ?? 48_000;
    FakeContext.all.push(this);
  }
  createMediaStreamDestination() {
    const track = new FakeTrack();
    FakeContext.track = track;
    return { stream: { getTracks: () => [track], getAudioTracks: () => [track] } };
  }
  createBuffer(_channels: number, length: number, rate: number) {
    const data = new Float32Array(length);
    return { data, duration: length / rate, copyToChannel: (from: Float32Array) => data.set(from) };
  }
  createBufferSource() {
    const node = {
      buffer: null as null | { data: Float32Array },
      connect() {},
      start: (at: number) => { this.played.push({ at, samples: [...node.buffer!.data] }); },
    };
    return node;
  }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createScriptProcessor() { return { onaudioprocess: null, connect() {}, disconnect() {} }; }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  resume() { return Promise.resolve(); }
  close() { this.closed = true; return Promise.resolve(); }
}

class Recorder {
  static all: Recorder[] = [];
  static isTypeSupported() { return true; }
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() { Recorder.all.push(this); }
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(1024)]) });
      this.onstop?.();
    });
  }
}

class Socket {
  static OPEN = 1;
  static opened = 0;
  readyState = 0;
  constructor() { Socket.opened += 1; }
  send() {}
  close() { this.readyState = 3; }
}

const scope = window as Window & { GajaeMobile?: unknown };
const replaced = ([
  [window, 'AudioContext', FakeContext],
  [globalThis, 'AudioContext', FakeContext],
  [globalThis, 'MediaRecorder', Recorder],
  [globalThis, 'WebSocket', Socket],
  [navigator, 'mediaDevices', undefined],
  [window, 'isSecureContext', false],
] as Array<[object, string, unknown]>).map(([owner, name, value]) => (
  { owner, name, value, original: Object.getOwnPropertyDescriptor(owner, name) }
));
const originalFetch = globalThis.fetch;
const i18n = createInstance();
await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { chat: english } } });

let requests: Request[];
let refusal: string | null;
let emit: (message: unknown) => void;
let errors: string[];
let transcripts: string[];
let starts: number;

function installShell() {
  let listener: (event: { data: string }) => void = () => {};
  emit = (message) => listener({ data: JSON.stringify(message) });
  scope.GajaeMobile = {
    addEventListener: (_type: string, next: typeof listener) => { listener = next; },
    postMessage: (raw: string) => {
      const request = JSON.parse(raw) as Request;
      requests.push(request);
      queueMicrotask(() => emit(refusal === null ? { id: request.id, value: null } : { id: request.id, error: refusal }));
    },
  };
}

beforeEach(() => {
  resetComposerFreezeForTests();
  requests = [];
  refusal = null;
  errors = [];
  transcripts = [];
  starts = 0;
  FakeContext.all = [];
  Recorder.all = [];
  Socket.opened = 0;
  for (const { owner, name, value } of replaced) Object.defineProperty(owner, name, { configurable: true, writable: true, value });
  globalThis.fetch = (async () => Response.json({ text: 'spoken' })) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  resetComposerFreezeForTests();
  delete scope.GajaeMobile;
  globalThis.fetch = originalFetch;
  for (const { owner, name, original } of [...replaced].reverse()) {
    if (original) Object.defineProperty(owner, name, original);
    else Reflect.deleteProperty(owner, name);
  }
});

const wrapper = ({ children }: { children: ReactNode }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
const voice = (streaming = false) => renderHook(() => useVoiceInput(
  (text) => { transcripts.push(text); },
  (message) => errors.push(message),
  'A',
  { streaming, onStart: () => { starts += 1; } },
), { wrapper });
const ops = () => requests.map(({ op }) => op);

async function recordNatively(streaming = false) {
  installShell();
  const view = voice(streaming);
  act(() => view.result.current.toggle());
  await waitFor(() => assert.equal(view.result.current.state, 'recording'));
  return { view, capture: requests[0]!.capture };
}

test('native audio plays into the recorded stream in order, and stopping ends the capture', async () => {
  const { view, capture } = await recordNatively();
  const context = FakeContext.all[0]!;
  assert.equal(context.sampleRate, 16_000);
  // 16-bit little-endian: 0x4000, -0x8000.
  emit({ event: 'voice.audio', capture, data: btoa('\x00\x40\x00\x80') });
  emit({ event: 'voice.audio', capture: 'another', data: btoa('\x01\x01') });
  emit({ event: 'voice.audio', capture, data: btoa('\x00\x20') });
  assert.deepEqual(context.played.map(({ samples }) => samples), [[0.5, -1], [0.25]]);
  assert.ok(context.played[0]!.at > context.currentTime);
  assert.ok(Math.abs(context.played[1]!.at - context.played[0]!.at - 2 / 16_000) < 1e-9, 'chunks are gapless');

  act(() => view.result.current.stop());
  await waitFor(() => assert.deepEqual(transcripts, ['spoken']));
  await waitFor(() => assert.equal(view.result.current.state, 'idle'));
  assert.deepEqual(requests.map(({ op, capture: id }) => [op, id]), [['voice.start', capture], ['voice.stop', capture]]);
  assert.equal(FakeContext.track.stops, 1);
  assert.equal(context.closed, true);
  emit({ event: 'voice.audio', capture, data: btoa('\x00\x20') });
  assert.equal(context.played.length, 2, 'late audio is ignored');
  assert.deepEqual(errors, []);
});

test('streaming uses the native microphone and stops it', async () => {
  const { view } = await recordNatively(true);
  assert.equal(Socket.opened, 1);
  act(() => view.result.current.stop());
  assert.deepEqual(ops(), ['voice.start', 'voice.stop']);
});

test('leaving the composer or the page stops the native capture', async () => {
  const { view } = await recordNatively();
  view.unmount();
  assert.deepEqual(ops(), ['voice.start', 'voice.stop']);

  requests = [];
  const next = await recordNatively();
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  assert.deepEqual(ops(), ['voice.start', 'voice.stop']);
  await waitFor(() => assert.equal(next.view.result.current.state, 'idle'));
});

test('a capture ended by Android finishes the recording with what was said', async () => {
  const { view, capture } = await recordNatively();
  act(() => emit({ event: 'voice.end', capture }));
  await waitFor(() => assert.deepEqual(transcripts, ['spoken']));
  await waitFor(() => assert.equal(view.result.current.state, 'idle'));
  assert.deepEqual(errors, []);
});

for (const [name, answer, message] of [
  ['a refused permission', 'microphone-denied', 'Microphone access denied.'],
  ['an older app', 'Unknown request.', english.voice.outdated],
  ['a busy microphone', 'Could not open the microphone.', 'Mic error: Could not open the microphone.'],
] as const) {
  test(`${name} is reported and leaves nothing running`, async () => {
    installShell();
    refusal = answer;
    const view = voice();
    act(() => view.result.current.toggle());
    await waitFor(() => assert.deepEqual(errors, [message]));
    assert.equal(view.result.current.state, 'idle');
    assert.equal(Recorder.all.length, 0);
    assert.equal(FakeContext.track.stops, 1);
    assert.equal(FakeContext.all[0]!.closed, true);
  });
}

test('a browser on plain HTTP explains itself without recording or connecting', async () => {
  const view = voice(true);
  await act(async () => view.result.current.toggle());
  assert.deepEqual(errors, ['Voice input does not work over HTTP']);
  assert.equal(view.result.current.state, 'idle');
  assert.equal(starts, 0);
  assert.equal(Socket.opened, 0);
  assert.equal(Recorder.all.length, 0);
  assert.equal(FakeContext.all.length, 0);
});
