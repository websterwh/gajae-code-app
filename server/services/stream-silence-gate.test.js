import assert from 'node:assert/strict';
import test from 'node:test';

import { createStreamSilenceGate, streamSilenceThreshold } from './stream-silence-gate.js';

function audio(frames, amplitude = 0) {
  const bytes = Buffer.alloc(frames * 640);
  for (let i = 0; i < bytes.length; i += 2) bytes.writeInt16LE(i % 4 === 0 ? amplitude : -amplitude, i);
  return bytes;
}

test('silence and faint noise never reach recognition or become speech on stop', () => {
  const gate = createStreamSilenceGate();
  assert.equal(gate.push(audio(250)).length, 0);
  assert.equal(gate.push(audio(100, 50)).length, 0);
  assert.equal(gate.finish().length, 0);
  assert.equal(gate.heardSpeech, false);
});

test('keeps speech, 200ms onset context, short pauses and 300ms trailing context', () => {
  const gate = createStreamSilenceGate();
  assert.equal(gate.push(audio(100)).length, 0);
  assert.equal(gate.push(audio(1, 400)).length, 0);
  assert.deepEqual(gate.push(audio(1, 400)), Buffer.concat([audio(8), audio(2, 400)]));
  assert.equal(gate.heardSpeech, true);
  assert.deepEqual(gate.push(audio(5)), audio(5));
  assert.deepEqual(gate.push(audio(1, 400)), audio(1, 400));
  assert.deepEqual(gate.push(audio(100)), audio(15));
  assert.deepEqual(gate.push(audio(2, 400)), Buffer.concat([audio(8), audio(2, 400)]));
  assert.equal(gate.finish().length, 0);
});

test('arbitrary capture chunk boundaries preserve PCM and final fractional frame', () => {
  const gate = createStreamSilenceGate();
  const samples = audio(3, 400);
  const parts = [gate.push(samples.subarray(0, 682)), gate.push(samples.subarray(682, 1300)), gate.push(samples.subarray(1300))];
  assert.deepEqual(Buffer.concat(parts), samples);
  const fraction = Buffer.alloc(100, 1);
  assert.equal(gate.push(fraction).length, 0);
  assert.deepEqual(gate.finish(), fraction);
});

test('a brief click does not open the gate; zero disables filtering', () => {
  const gate = createStreamSilenceGate();
  assert.equal(gate.push(audio(1, 3000)).length, 0);
  assert.equal(gate.push(audio(20)).length, 0);
  assert.equal(gate.heardSpeech, false);
  const disabled = createStreamSilenceGate(0);
  assert.deepEqual(disabled.push(audio(10)), audio(10));
  assert.equal(disabled.heardSpeech, true);
  assert.equal(streamSilenceThreshold('0'), 0);
  assert.equal(streamSilenceThreshold('0.003'), 0.003);
  assert.equal(streamSilenceThreshold('invalid'), 0.005);
});
