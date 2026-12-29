import { randomUUID } from 'node:crypto';
import net from 'node:net';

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
/** A push usually arrives within a second or two; a sleeping network takes longer. */
const WAKE_TIMEOUT_MS = 20_000;
const LOCKED = 'The phone is locked or its screen is off. Ask the user to unlock it, then try again.';
const ADB_DEFAULT_TARGET_PORT = 5555;
/** Raw chunk size; base64 expansion keeps every WebSocket frame well below MAX_FRAME_BYTES. */
const ADB_CHUNK_BYTES = 32 * 1024;
const ADB_OPEN_TIMEOUT_MS = 15_000;
/** The tunnel belongs to no session, so the phone of the server's owner is woken. */
const ADB_WAKE_SESSION = '';

type Reply = {
  type?: unknown;
  id?: unknown;
  ok?: unknown;
  result?: unknown;
  error?: unknown;
  streamId?: unknown;
  data?: unknown;
};
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };
type AdbStream = {
  socket: net.Socket;
  opened: boolean;
  pendingChunks: Buffer[];
  timer: NodeJS.Timeout;
};
export type AdbTunnelStatus = {
  running: boolean;
  host: '127.0.0.1';
  listenPort: number | null;
  targetPort: number;
  activeStreams: number;
  phoneConnected: boolean;
  onDemand: boolean;
};
export type AdbTunnelOptions = {
  listenPort?: number;
  targetPort?: number;
};
/** Asks the phone by push to connect, for the time an agent needs it. */
export type PhoneWaker = { available: (appSessionId: string) => boolean; wake: (appSessionId: string) => Promise<boolean> };

/**
 * The phone that currently allows control. The Android app opens this socket
 * itself with the user's sign-in session, so it stays connected while another
 * app is in front, and any session of that server can reach it.
 *
 * An idle connection costs the phone battery. A phone that can be woken by push
 * therefore connects on demand and is released once no session needs it.
 */
export class PhoneControlHub {
  private phone: WebSocket | null = null;
  private locked = false;
  private onDemand = false;
  private waker: PhoneWaker | null = null;
  private readonly users = new Map<string, { controller: AbortController; runId: string }>();
  private readonly waiting = new Set<() => void>();
  private readonly pending = new Map<string, Pending>();
  private readonly adbStreams = new Map<string, AdbStream>();
  private adbServer: net.Server | null = null;
  private adbListenPort: number | null = null;
  private adbTargetPort = ADB_DEFAULT_TARGET_PORT;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly timeoutMs = ACTION_TIMEOUT_MS, private readonly wakeTimeoutMs = WAKE_TIMEOUT_MS) {}

  configureWaker(waker: PhoneWaker): void {
    this.waker = waker;
  }

  handle(socket: WebSocket, onDemand = false): void {
    // The newest phone wins: a reconnect must not wait for the old socket to die.
    const previous = this.phone;
    this.phone = socket;
    this.locked = false;
    this.onDemand = onDemand;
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
      this.failAll(this.locked ? LOCKED : 'The phone disconnected or control was stopped.');
    });
    for (const connected of [...this.waiting]) connected();
    if (!this.users.size && !this.adbStreams.size && !this.adbServer) this.releaseIdlePhone();
  }

  /** The session's run ended. The last one lets an on-demand phone disconnect. */
  release(appSessionId: string): void {
    const session = this.users.get(appSessionId);
    if (!session) return;
    this.users.delete(appSessionId);
    session.controller.abort(new Error('The phone session ended.'));
    if (!this.users.size && !this.adbStreams.size && !this.adbServer) this.releaseIdlePhone();
  }

  private releaseIdlePhone(): void {
    if (!this.onDemand || !this.connected()) return;
    const phone = this.phone!;
    this.phone = null;
    phone.send(JSON.stringify({ type: 'release' }));
  }

  adbTunnelStatus(): AdbTunnelStatus {
    return {
      running: this.adbServer !== null && this.adbListenPort !== null,
      host: '127.0.0.1',
      listenPort: this.adbListenPort,
      targetPort: this.adbTargetPort,
      activeStreams: this.adbStreams.size,
      phoneConnected: this.connected(),
      onDemand: this.onDemand,
    };
  }

  async startAdbTunnel(options?: AdbTunnelOptions): Promise<AdbTunnelStatus> {
    const requestedListen = options?.listenPort ?? 0;
    const requestedTarget = options?.targetPort ?? ADB_DEFAULT_TARGET_PORT;
    if (!Number.isInteger(requestedListen) || requestedListen < 0 || requestedListen > 65535) {
      throw new Error('listenPort must be an integer between 0 and 65535.');
    }
    if (!Number.isInteger(requestedTarget) || requestedTarget < 1 || requestedTarget > 65535) {
      throw new Error('targetPort must be an integer between 1 and 65535.');
    }
    if (this.adbServer && this.adbTargetPort === requestedTarget && (requestedListen === 0 || requestedListen === this.adbListenPort)) {
      return this.adbTunnelStatus();
    }
    await this.stopAdbTunnel();
    this.adbTargetPort = requestedTarget;
    const server = net.createServer((socket) => {
      void this.handleAdbClient(socket);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(requestedListen, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    server.on('error', () => {
      if (this.adbServer === server) {
        void this.stopAdbTunnel();
      }
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('Failed to bind loopback ADB tunnel port.');
    }
    this.adbServer = server;
    this.adbListenPort = address.port;
    return this.adbTunnelStatus();
  }

  async stopAdbTunnel(): Promise<AdbTunnelStatus> {
    for (const streamId of [...this.adbStreams.keys()]) {
      this.closeAdbStream(streamId, true);
    }
    const server = this.adbServer;
    this.adbServer = null;
    this.adbListenPort = null;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
    if (!this.users.size && !this.adbStreams.size) this.releaseIdlePhone();
    return this.adbTunnelStatus();
  }

  private async handleAdbClient(socket: net.Socket): Promise<void> {
    socket.setNoDelay(true);
    const streamId = randomUUID();
    const timer = setTimeout(() => {
      this.closeAdbStream(streamId, true);
    }, this.wakeTimeoutMs + ADB_OPEN_TIMEOUT_MS);
    const stream: AdbStream = { socket, opened: false, pendingChunks: [], timer };
    this.adbStreams.set(streamId, stream);

    socket.on('data', (chunk: Buffer) => {
      const current = this.adbStreams.get(streamId);
      if (!current) return;
      if (!current.opened) {
        current.pendingChunks.push(chunk);
        return;
      }
      this.sendAdbChunks(streamId, chunk);
    });
    socket.on('close', () => this.closeAdbStream(streamId, true));
    socket.on('error', () => this.closeAdbStream(streamId, true));

    await this.ensureConnected(ADB_WAKE_SESSION);
    // The client may have given up while the phone was waking.
    if (!this.adbStreams.has(streamId)) return;
    if (!this.connected()) {
      this.closeAdbStream(streamId, false);
      return;
    }
    this.phone!.send(JSON.stringify({ type: 'adb.open', streamId, port: this.adbTargetPort }));
  }

  private sendAdbChunks(streamId: string, chunk: Buffer): void {
    const phone = this.phone;
    if (!phone || !this.connected()) {
      this.closeAdbStream(streamId, false);
      return;
    }
    for (let offset = 0; offset < chunk.length; offset += ADB_CHUNK_BYTES) {
      const slice = chunk.subarray(offset, Math.min(offset + ADB_CHUNK_BYTES, chunk.length));
      phone.send(JSON.stringify({ type: 'adb.data', streamId, data: slice.toString('base64') }));
    }
  }

  private closeAdbStream(streamId: string, notifyPhone: boolean): void {
    const stream = this.adbStreams.get(streamId);
    if (!stream) return;
    this.adbStreams.delete(streamId);
    clearTimeout(stream.timer);
    if (notifyPhone && this.phone && this.connected()) {
      this.phone.send(JSON.stringify({ type: 'adb.close', streamId }));
    }
    if (!stream.socket.destroyed) stream.socket.destroy();
    if (!this.users.size && !this.adbStreams.size && !this.adbServer) this.releaseIdlePhone();
  }

  async run(appSessionId: string, action: unknown, signal?: AbortSignal): Promise<unknown> {
    if ((action as { action?: unknown } | null)?.action === 'status') {
      if (this.connected()) return { connected: true };
      if (this.waker?.available(appSessionId)) return { connected: false, connectsOnDemand: true };
      return { connected: false, ...(this.locked ? { locked: true } : {}) };
    }
    const session = this.users.get(appSessionId) ?? { controller: new AbortController(), runId: randomUUID() };
    this.users.set(appSessionId, session);
    const active = signal ? AbortSignal.any([signal, session.controller.signal]) : session.controller.signal;
    // Sessions share one screen, so their actions run one at a time.
    const next = this.queue.then(async () => {
      await this.ensureConnected(appSessionId, active);
      return this.send(appSessionId, session.runId, action, active);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private connected(): boolean {
    return this.phone?.readyState === OPEN;
  }

  private async ensureConnected(appSessionId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.connected() || !this.waker?.available(appSessionId)) return;
    // What an earlier connection said about the lock may no longer be true.
    this.locked = false;
    let settle!: () => void;
    const connected = new Promise<void>((resolve) => { settle = resolve; });
    this.waiting.add(settle);
    const timer = setTimeout(settle, this.wakeTimeoutMs);
    signal?.addEventListener('abort', settle, { once: true });
    try {
      void this.waker.wake(appSessionId).then((sent) => { if (!sent) settle(); }, settle);
      await connected;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', settle);
      this.waiting.delete(settle);
    }
  }

  private send(appSessionId: string, runId: string, action: unknown, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    const phone = this.phone;
    if (this.locked) throw new Error(LOCKED);
    if (!phone || !this.connected()) {
      throw new Error('No phone is connected. Ask the user to check that the phone is online and that phone control is on in the Gajae Android app: Settings > Phone > Allow phone control.');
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
      phone.send(JSON.stringify({ type: 'action', id, sessionId: appSessionId, runId, action }));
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
    if (typeof reply?.type === 'string' && reply.type.startsWith('adb.')) {
      const streamId = typeof reply.streamId === 'string' ? reply.streamId : undefined;
      if (!streamId) return;
      const stream = this.adbStreams.get(streamId);
      if (!stream) return;
      if (reply.type === 'adb.opened') {
        clearTimeout(stream.timer);
        stream.opened = true;
        const queued = stream.pendingChunks;
        stream.pendingChunks = [];
        for (const chunk of queued) this.sendAdbChunks(streamId, chunk);
      } else if (reply.type === 'adb.data') {
        if (typeof reply.data === 'string' && !stream.socket.destroyed) {
          stream.socket.write(Buffer.from(reply.data, 'base64'));
        }
      } else if (reply.type === 'adb.close' || reply.type === 'adb.error') {
        this.closeAdbStream(streamId, false);
      }
      return;
    }
    const request = typeof reply?.id === 'string' ? this.pending.get(reply.id) : undefined;
    if (!request) return;
    if (reply.ok === true) request.resolve(reply.result ?? null);
    else request.reject(new Error(typeof reply.error === 'string' ? reply.error : 'The phone refused this action.'));
  }

  private failAll(reason: string): void {
    for (const request of [...this.pending.values()]) request.reject(new Error(reason));
    for (const streamId of [...this.adbStreams.keys()]) this.closeAdbStream(streamId, false);
  }
}

const phoneControlHub = new PhoneControlHub();

/** Only a phone that can be woken again asks for `ondemand`; others must stay connected. */
export const handlePhoneConnection = (socket: WebSocket, url = ''): void =>
  phoneControlHub.handle(socket, new URL(url, 'http://localhost').searchParams.get('ondemand') === '1');

export const configurePhoneWaker = (waker: PhoneWaker): void => phoneControlHub.configureWaker(waker);

export const releasePhone = (appSessionId: string): void => phoneControlHub.release(appSessionId);

export const runPhoneAction = (appSessionId: string, action: unknown, signal?: AbortSignal): Promise<unknown> =>
  phoneControlHub.run(appSessionId, action, signal);

export const getPhoneAdbTunnelStatus = (): AdbTunnelStatus => phoneControlHub.adbTunnelStatus();

export const startPhoneAdbTunnel = (options?: AdbTunnelOptions): Promise<AdbTunnelStatus> =>
  phoneControlHub.startAdbTunnel(options);

export const stopPhoneAdbTunnel = (): Promise<AdbTunnelStatus> => phoneControlHub.stopAdbTunnel();
