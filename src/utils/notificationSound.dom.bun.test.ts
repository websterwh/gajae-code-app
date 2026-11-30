import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

/*
 * The tone is a browser output stream while it plays: leaving its context
 * running is what kept the tab's "playing audio" indicator on after the sound
 * had finished. These assertions pin both halves - the notes themselves and
 * the suspend that releases the stream - by installing a fake AudioContext
 * before the module captures it.
 */

type FakeOscillator = {
  type: string;
  started: number | null;
  stopped: number | null;
  onended: (() => void) | null;
  frequency: { setValueAtTime: () => void };
  connect: () => void;
  disconnect: () => void;
  start: (when: number) => void;
  stop: (when: number) => void;
};

class FakeContext {
  static instances: FakeContext[] = [];
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = { connect: () => undefined };
  suspendCalls = 0;
  resumeCalls = 0;
  oscillators: FakeOscillator[] = [];

  constructor() {
    FakeContext.instances.push(this);
  }

  createOscillator(): FakeOscillator {
    const oscillator: FakeOscillator = {
      type: 'sine',
      started: null,
      stopped: null,
      onended: null,
      frequency: { setValueAtTime: () => undefined },
      connect: () => undefined,
      disconnect: () => undefined,
      start: (when) => { oscillator.started = when; },
      stop: (when) => { oscillator.stopped = when; },
    };
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createGain() {
    return {
      gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
      connect: () => undefined,
      disconnect: () => undefined,
    };
  }

  async resume() { this.resumeCalls += 1; this.state = 'running'; }
  async suspend() { this.suspendCalls += 1; this.state = 'suspended'; }
}

Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeContext });
const { playNotificationSound, playPushNotificationSound, setNotificationSoundEnabled } = await import('./notificationSound');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  setNotificationSoundEnabled(true);
});

test('a tone schedules both notes and then suspends the context so the tab stops reporting audio', async () => {
  await playNotificationSound({ force: true });
  const context = FakeContext.instances.at(-1);
  assert.ok(context, 'a context was created');
  assert.equal(context.oscillators.length, 2);
  for (const oscillator of context.oscillators) {
    assert.ok(oscillator.started !== null, 'each note is scheduled');
    assert.ok(oscillator.stopped !== null && oscillator.stopped > oscillator.started!, 'each note is stopped');
  }

  assert.equal(context.suspendCalls, 0, 'suspending waits for the notes to finish');
  await wait(800);
  assert.equal(context.suspendCalls, 1);
  assert.equal(context.state, 'suspended');

  // A later tone reuses the parked context.
  await playNotificationSound({ force: true });
  assert.equal(context.resumeCalls, 1);
  assert.equal(context.oscillators.length, 4);
});

test('the preference silences the tone entirely, and force bypasses it', async () => {
  setNotificationSoundEnabled(false);
  const created = FakeContext.instances.length;
  await playNotificationSound();
  assert.equal(FakeContext.instances.length, created, 'a silenced tone does not even open a context');

  const context = FakeContext.instances.at(-1);
  assert.ok(context);
  const notesBefore = context.oscillators.length;
  await playNotificationSound({ force: true });
  assert.equal(context.oscillators.length - notesBefore, 2, 'force plays the notes anyway');
});


test('push uses the same two notes and coalesces a nearby automatic chat alert', async () => {
  const context = FakeContext.instances.at(-1)!;
  const before = context.oscillators.length;
  assert.equal(await playPushNotificationSound(Date.now() + 700), true);
  assert.equal(context.oscillators.length, before + 2);
  await playNotificationSound();
  assert.equal(context.oscillators.length, before + 2);
  assert.equal(await playPushNotificationSound(Date.now() - 1), false, 'expired handoffs fall back without a late chime');
  setNotificationSoundEnabled(false);
  assert.equal(await playPushNotificationSound(Date.now() + 700), true, 'muting is handled without native fallback');
  assert.equal(context.oscillators.length, before + 2);
});
