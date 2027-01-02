/**
 * The Android app (mobile-rs) injects `window.GajaeMobile` into the configured
 * server's pages only. It carries JSON requests to the native side and answers
 * by id; the native side also pushes `navigate` when a notification is tapped, and
 * `voice.audio` / `voice.end` while it records the microphone for the page, and
 * `paste.image` when the keyboard inserts an image.
 */
type Channel = {
  postMessage: (message: string) => void;
  addEventListener: (type: 'message', listener: (event: { data: string }) => void) => void;
};
type Answer = { id?: number; value?: unknown; error?: string; event?: string; sessionId?: unknown; capture?: string; data?: string; name?: string; mime?: string };
type VoiceListener = { audio: (data: string) => void; end: () => void };
type Waiting = { resolve: (value: unknown) => void; reject: (error: Error) => void };

const CHUNK_BYTES = 384 * 1024;

const waiting = new Map<number, Waiting>();
let connected: Channel | null = null;
let nextId = 1;
let onNavigate: ((sessionId: unknown) => void) | null = null;
const voiceListeners = new Map<string, VoiceListener>();

const channel = (): Channel | undefined =>
  typeof window === 'undefined' ? undefined : (window as Window & { GajaeMobile?: Channel }).GajaeMobile;

export const isMobileShell = (): boolean => channel() !== undefined;

// The user may switch chats while Android reads the image.
const pasteTargets = new Map<string, { field: HTMLTextAreaElement; url: string }>();

function pasteImage({ capture, data, name, mime }: Answer): void {
  if (!capture) return;
  const target = pasteTargets.get(capture);
  pasteTargets.delete(capture);
  if (!target || target.field !== document.activeElement || target.url !== location.href || !data || !name || !mime) return;
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([bytes], name, { type: mime }));
  target.field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
}

function receive(event: { data: string }): void {
  const answer = JSON.parse(event.data) as Answer;
  if (answer.event === 'navigate') {
    onNavigate?.(answer.sessionId);
    return;
  }
  if (answer.event === 'paste.begin') {
    const field = document.activeElement;
    if (answer.capture && field instanceof HTMLTextAreaElement && field.closest('[data-composer-root]')) {
      pasteTargets.set(answer.capture, { field, url: location.href });
    }
    return;
  }
  if (answer.event === 'paste.image') {
    pasteImage(answer);
    return;
  }
  if (answer.event === 'voice.audio') {
    voiceListeners.get(answer.capture!)?.audio(answer.data!);
    return;
  }
  if (answer.event === 'voice.end') {
    voiceListeners.get(answer.capture!)?.end();
    return;
  }
  const request = answer.id === undefined ? undefined : waiting.get(answer.id);
  if (!request) return;
  waiting.delete(answer.id!);
  if (answer.error !== undefined) request.reject(new Error(answer.error));
  else request.resolve(answer.value);
}

export function mobileRequest<T>(op: string, fields: Record<string, unknown> = {}): Promise<T> {
  const target = channel();
  if (!target) return Promise.reject(new Error('mobile-shell-unavailable'));
  if (connected !== target) {
    connected = target;
    target.addEventListener('message', receive);
  }
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
    target.postMessage(JSON.stringify({ ...fields, id, op }));
  });
}

/**
 * Reports the session whose notification opened the app, now and later. Without
 * one, `restore` gets the page that was open when Android discarded the app.
 */
export function listenForMobileNavigation(listener: (sessionId: unknown) => void, restore?: (path: unknown) => void): () => void {
  onNavigate = listener;
  void mobileRequest<{ sessionId: unknown; path?: unknown }>('hello').then(({ sessionId, path }) => {
    if (sessionId) listener(sessionId);
    else if (path) restore?.(path);
  }).catch((error: unknown) => console.error('[mobile] The native shell did not answer:', error));
  return () => { if (onNavigate === listener) onNavigate = null; };
}

/** Receives one native recording: base64 16-bit PCM in order, then its end. */
export function listenForMobileVoice(capture: string, listener: VoiceListener): () => void {
  voiceListeners.set(capture, listener);
  return () => { voiceListeners.delete(capture); };
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** Android WebView cannot save blob URLs, so the bytes go to native in order. */
export async function saveBlobToPhone(blob: Blob, name: string): Promise<void> {
  const download = await mobileRequest<string>('download.begin', { name, mime: blob.type });
  let complete = false;
  try {
    for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
      await mobileRequest('download.chunk', { download, data: base64(bytes) });
    }
    complete = true;
  } finally {
    await mobileRequest('download.end', { download, complete });
  }
}
