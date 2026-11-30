const SOUND_PREFERENCE = 'notificationSoundEnabled';
const audioApi = typeof window === 'undefined'
  ? undefined
  : window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

let sharedContext: AudioContext | null = null;
let suspendTimer: ReturnType<typeof setTimeout> | null = null;
let lastAutomaticToneAt = -Infinity;
const AUTOMATIC_TONE_GAP_MS = 1200;

/** How long after the last note starts the context can be parked, in ms. */
const TONE_TAIL_MS = 700;

const preferenceAllowsSound = (): boolean => typeof localStorage === 'undefined'
  || localStorage.getItem(SOUND_PREFERENCE) !== 'false';

export const setNotificationSoundEnabled = (enabled: boolean): void => {
  if (typeof localStorage !== 'undefined') localStorage.setItem(SOUND_PREFERENCE, `${enabled}`);
};

const contextForPlayback = (): AudioContext | null => {
  if (!audioApi) return null;
  sharedContext ??= new audioApi();
  return sharedContext;
};

/**
 * A context left running keeps a live output stream on the tab, so browsers
 * keep showing the "this tab is playing audio" indicator long after the tone
 * has ended. Suspending it once the notes are over releases the stream; the
 * next tone resumes it.
 */
const suspendWhenSilent = (context: AudioContext): void => {
  if (suspendTimer) clearTimeout(suspendTimer);
  suspendTimer = setTimeout(() => {
    suspendTimer = null;
    if (sharedContext !== context || context.state !== 'running') return;
    void context.suspend().catch(() => {});
  }, TONE_TAIL_MS);
};

const addNote = (context: AudioContext, frequency: number, time: number, length: number, volume: number): void => {
  const source = context.createOscillator();
  const envelope = context.createGain();
  source.type = 'sine';
  source.frequency.setValueAtTime(frequency, time);
  envelope.gain.setValueAtTime(0.0001, time);
  envelope.gain.exponentialRampToValueAtTime(volume, time + 0.015);
  envelope.gain.exponentialRampToValueAtTime(0.0001, time + length);
  source.connect(envelope);
  envelope.connect(context.destination);
  source.onended = () => {
    try {
      source.disconnect();
      envelope.disconnect();
    } catch {
      /* already disconnected */
    }
  };
  source.start(time);
  source.stop(time + length + 0.02);
};

/** Unlock the same context in the explicit test-notification click gesture. */
export async function prepareNotificationSound(): Promise<void> {
  if (!preferenceAllowsSound()) return;
  try {
    const context = contextForPlayback();
    if (!context) return;
    if (context.state === 'suspended') await context.resume();
    if (context.state === 'running') suspendWhenSilent(context);
  } catch { /* native notification remains available if autoplay is blocked */ }
}

async function playTone({ force = false, deadline = Infinity } = {}): Promise<boolean> {
  if (Date.now() >= deadline) return false;
  if (!force && !preferenceAllowsSound()) return true;
  // Websocket and push can report the same completion within a moment of
  // each other. Coalesce automatic chimes, but never a manual sound preview.
  if (!force && Date.now() - lastAutomaticToneAt < AUTOMATIC_TONE_GAP_MS) return true;

  try {
    const context = contextForPlayback();
    if (!context) return false;
    if (context.state === 'suspended') await context.resume();
    if (context.state !== 'running' || Date.now() >= deadline) {
      if (context.state === 'running') suspendWhenSilent(context);
      return false;
    }
    if (!force && !preferenceAllowsSound()) { suspendWhenSilent(context); return true; }
    if (!force && Date.now() - lastAutomaticToneAt < AUTOMATIC_TONE_GAP_MS) { suspendWhenSilent(context); return true; }
    const firstNoteAt = context.currentTime;
    addNote(context, 740, firstNoteAt, 0.12, 0.075);
    addNote(context, 988, firstNoteAt + 0.11, 0.16, 0.06);
    if (!force) lastAutomaticToneAt = Date.now();
    suspendWhenSilent(context);
    return true;
  } catch (error) {
    // Autoplay policy can reject playback before an interaction occurs.
    console.warn('Unable to play notification sound:', error);
    return false;
  }
}

export async function playNotificationSound(options: { force?: boolean } = {}): Promise<void> {
  await playTone(options);
}

export function playPushNotificationSound(deadline: number): Promise<boolean> {
  return playTone({ deadline });
}

export const playChatCompletionSound = (options = {}): Promise<void> => playNotificationSound(options);
