import { isMobileShell, listenForMobileVoice, mobileRequest } from './mobileShell';
import { randomUUID } from './uuid';

/** The rate VoiceCapture.kt records at. */
const NATIVE_SAMPLE_RATE = 16_000;
/** Absorbs the uneven arrival of native chunks, in seconds. */
const PLAYBACK_LEAD = 0.08;
/** What ShellPlugin.kt answers for an op its version does not have. */
const UNKNOWN_OP = 'Unknown request.';

/** The installed Android app cannot record for the page yet. */
export class OutdatedAppError extends Error {}

const browserCanRecord = (): boolean => typeof navigator.mediaDevices?.getUserMedia === 'function';

/** Browsers hide the microphone from http: pages; only the Android app can stand in. */
export const isMicrophoneInsecure = (): boolean =>
  !browserCanRecord() && !isMobileShell() && !window.isSecureContext;

/** Stopping the returned stream's tracks ends the capture, native or not. */
export function acquireMicrophone(): Promise<MediaStream> {
  if (browserCanRecord() || !isMobileShell()) {
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  }
  return recordInShell();
}

function samples(data: string): Float32Array<ArrayBuffer> {
  const binary = atob(data);
  const pcm = new Float32Array(binary.length >> 1);
  for (let index = 0; index < pcm.length; index += 1) {
    const value = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8);
    pcm[index] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
  }
  return pcm;
}

async function recordInShell(): Promise<MediaStream> {
  // Created before anything is awaited, while the tap still permits audio.
  const context = new AudioContext({ sampleRate: NATIVE_SAMPLE_RATE });
  const output = context.createMediaStreamDestination();
  const track = output.stream.getAudioTracks()[0]!;
  const stopTrack = track.stop.bind(track);
  const capture = randomUUID();
  let open = true;
  let playAt = 0;

  const release = () => {
    open = false;
    unlisten();
    window.removeEventListener('pagehide', end);
    stopTrack();
    void context.close().catch(() => {});
  };
  track.stop = () => {
    if (!open) return;
    release();
    mobileRequest('voice.stop', { capture })
      .catch((error: unknown) => console.error('[mobile] Could not stop the microphone:', error));
  };
  // A track stopped by script stays silent about it, so announce this one.
  const end = () => {
    track.dispatchEvent(new Event('ended'));
    track.stop();
  };
  const unlisten = listenForMobileVoice(capture, {
    audio: (data) => {
      const pcm = samples(data);
      const buffer = context.createBuffer(1, pcm.length, NATIVE_SAMPLE_RATE);
      buffer.copyToChannel(pcm, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      if (playAt < context.currentTime) playAt = context.currentTime + PLAYBACK_LEAD;
      source.start(playAt);
      playAt += buffer.duration;
    },
    end,
  });
  window.addEventListener('pagehide', end);
  void context.resume().catch(() => {});

  try {
    await mobileRequest('voice.start', { capture });
  } catch (error) {
    if (open) release();
    const reason = (error as Error).message;
    if (reason === 'microphone-denied') throw new DOMException(reason, 'NotAllowedError');
    if (reason === UNKNOWN_OP) throw new OutdatedAppError(reason);
    throw error;
  }
  return output.stream;
}
