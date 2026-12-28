import { randomUUID } from 'node:crypto';

import type { WebSocket } from 'ws';

/**
 * Longer than the phone's own approval prompt, so a run the user is still
 * deciding about is answered by the phone rather than by this timer.
 */
const ACTION_TIMEOUT_MS = 90_000;
const MAX_FRAME_BYTES = 256 * 1024;
const OPEN = 1;
/** The phone closes with this code when it is locked, and reconnects once unlocked. */
const CLOSE_LOCKED = 4001;

type Reply = { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

/**
 * The phone that currently allows control. The Android app opens this socket
 * itself with the user's sign-in session, so it stays connected while another
 * app is in front, and any session of that server can reach it.
 */
export class PhoneControlHub {
  private phone: WebSocket | null = null;
  private locked = false;
  private readonly pending = new Map<string, Pending>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly timeoutMs = ACTION_TIMEOUT_MS) {}

  handle(socket: WebSocket): void {
    // The newest phone wins: a reconnect must not wait for the old socket to die.
    const previous = this.phone;
    this.phone = socket;
    this.locked = false;
    if (previous) {
      this.failAll('Another phone connection replaced this one.');
      previous.close(4000, 'Replaced');
    }
    socket.on('message', (raw) => {
      if (this.phone === socket) this.receive(socket, raw.toString());
    });
    socket.on('error', () => socket.terminate());
    socket.on('close', (code?: number) => {
      if (this.phone !== socket) return;
      this.phone = null;
      this.locked = code === CLOSE_LOCKED;
      this.failAll('The phone disconnected or control was stopped.');
    });
  }

  async run(appSessionId: string, action: unknown, signal?: AbortSignal): Promise<unknown> {
    if ((action as { action?: unknown } | null)?.action === 'status') {
      return { connected: this.connected(), ...(this.locked ? { locked: true } : {}) };
    }
    // Sessions share one screen, so their actions run one at a time.
    const next = this.queue.then(() => this.send(appSessionId, action, signal));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private connected(): boolean {
    return this.phone?.readyState === OPEN;
  }

  private send(appSessionId: string, action: unknown, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    const phone = this.phone;
    if (this.locked) {
      throw new Error('The phone is locked or its screen is off. Ask the user to unlock it; it reconnects by itself within a few seconds.');
    }
    if (!phone || !this.connected()) {
      throw new Error('No phone is connected. Turn on phone control in the Gajae Android app: Settings > Allow phone control.');
    }
    const id = randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const cancel = (reason: string) => {
        if (phone.readyState === OPEN) phone.send(JSON.stringify({ type: 'cancel', id }));
        this.pending.get(id)?.reject(new Error(reason));
      };
      const timer = setTimeout(() => cancel('The phone did not answer in time.'), this.timeoutMs);
      const onAbort = () => cancel('The phone action was cancelled.');
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
      };
      this.pending.set(id, {
        resolve: (value) => { settle(); resolve(value); },
        reject: (error) => { settle(); reject(error); },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      phone.send(JSON.stringify({ type: 'action', id, sessionId: appSessionId, action }));
    });
  }

  private receive(socket: WebSocket, raw: string): void {
    if (Buffer.byteLength(raw) > MAX_FRAME_BYTES) return socket.close(1009, 'Message too large');
    let reply: Reply;
    try {
      reply = JSON.parse(raw) as Reply;
    } catch {
      return socket.close(1007, 'Invalid message');
    }
    const request = typeof reply?.id === 'string' ? this.pending.get(reply.id) : undefined;
    if (!request) return;
    if (reply.ok === true) request.resolve(reply.result ?? null);
    else request.reject(new Error(typeof reply.error === 'string' ? reply.error : 'The phone refused this action.'));
  }

  private failAll(reason: string): void {
    for (const request of [...this.pending.values()]) request.reject(new Error(reason));
  }
}

const phoneControlHub = new PhoneControlHub();

export const handlePhoneConnection = (socket: WebSocket): void => phoneControlHub.handle(socket);

export const runPhoneAction = (appSessionId: string, action: unknown, signal?: AbortSignal): Promise<unknown> =>
  phoneControlHub.run(appSessionId, action, signal);
