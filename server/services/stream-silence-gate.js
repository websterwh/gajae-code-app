// Conservative energy-based silence gate for raw mono 16 kHz PCM16LE.
// This is not a neural speech detector: sufficiently loud noise may pass.
// Keep a little context on each side of speech rather than chopping words.
const FRAME_BYTES = 640; // 20 ms
const PRE_ROLL = 10; // 200 ms, including the onset frames
const HANGOVER = 15; // 300 ms
const ONSET = 2; // 40 ms

export function streamSilenceThreshold(value = process.env.VOICE_STREAM_SILENCE_RMS) {
  if (value === undefined || !String(value).trim()) return 0.005;
  const threshold = Number(value);
  return Number.isFinite(threshold) && threshold >= 0 && threshold <= 0.1 ? threshold : 0.005;
}

function energy(frame) {
  let power = 0;
  for (let offset = 0; offset < frame.length; offset += 2) {
    const sample = frame.readInt16LE(offset) / 32768;
    power += sample * sample;
  }
  return Math.sqrt(power / (frame.length / 2));
}

/** One gate per recording; never share state or audio between users. */
export function createStreamSilenceGate(threshold = streamSilenceThreshold()) {
  let carry = Buffer.alloc(0);
  let preRoll = [];
  let onset = 0;
  let tail = 0;
  let active = false;
  let heardSpeech = false;

  function consume(frame, output) {
    const voiced = energy(frame) >= threshold * (active ? 0.75 : 1);
    if (active) {
      output.push(frame);
      if (voiced) tail = HANGOVER;
      else if (--tail <= 0) { active = false; onset = 0; }
      return;
    }
    preRoll.push(frame);
    if (preRoll.length > PRE_ROLL) preRoll.shift();
    onset = voiced ? onset + 1 : 0;
    if (onset >= ONSET) {
      heardSpeech = true;
      active = true;
      tail = HANGOVER;
      output.push(...preRoll);
      preRoll = [];
    }
  }

  return {
    get heardSpeech() { return heardSpeech; },
    push(data) {
      const input = Buffer.from(data);
      if (input.length % 2 !== 0) throw new Error('Invalid PCM audio frame');
      if (threshold === 0) { heardSpeech ||= input.length > 0; return input; }
      const bytes = carry.length ? Buffer.concat([carry, input]) : input;
      const output = [];
      let offset = 0;
      for (; offset + FRAME_BYTES <= bytes.length; offset += FRAME_BYTES) {
        consume(bytes.subarray(offset, offset + FRAME_BYTES), output);
      }
      // Copy retained slices so a large input does not stay pinned in memory.
      carry = Buffer.from(bytes.subarray(offset));
      preRoll = preRoll.map(frame => Buffer.from(frame));
      return Buffer.concat(output);
    },
    finish() {
      // Keep the final fractional frame of a spoken phrase. A silent or
      // incomplete onset never becomes a new utterance just because Stop ran.
      const output = active && carry.length ? carry : Buffer.alloc(0);
      carry = Buffer.alloc(0);
      preRoll = [];
      return output;
    },
  };
}
