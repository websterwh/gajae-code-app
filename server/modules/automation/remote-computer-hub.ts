import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { WebSocket } from 'ws';

import {
  REMOTE_CUA_PROTOCOL_VERSION,
  isRemoteCuaMessage,
  type RemoteCuaComputerRequest,
  type RemoteCuaReadiness,
} from '../../../shared/remote-cua-protocol.js';

import { guardAgentDesktopCall } from './agent-desktop-capability.js';
import { isAgentDesktopSafeTool } from './agent-desktop-tools.js';
import { guardLocalMachineCall, isLocalMachineTool, type ComputerTool } from './local-machine-capability.js';
import { RemoteComputerDeviceRegistry } from './remote-computer-devices.js';

/**
 * How long one remote desktop call may run.
 *
 * Accessibility snapshots, screenshots and window listings are not fast on a
 * busy Mac: `desktop_snapshot` on a large app routinely needs 30-90 seconds.
 * The old 30 s cap rejected those calls while the companion was still working
 * on them, so the model retried a call that had in fact succeeded and the
 * transcript showed an error for every slow-but-successful step. The cap still
 * has to exist - a wedged companion must not hang a turn forever - so it is
 * generous rather than tight.
 */
const REMOTE_CALL_TIMEOUT_MS = 180_000;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
};
type Connection = { grantHash: string; pendingApproval: boolean; expiry?: NodeJS.Timeout; socket: WebSocket; pending: Map<string, Pending>; seen: Set<string> };

/** Multiplexes authenticated companion connections; no desktop capability lives on the server. */
export class RemoteComputerHub {
  private readonly connections = new Map<string, Connection>();
  /**
   * Fires 'changed' whenever anything the Settings page's device list
   * renders could have moved: a device connects/disconnects, registers,
   * gets approved, or reports readiness. Backs the SSE subscription in
   * automation.routes.ts so the client never has to poll - a plain
   * EventEmitter is enough since this process is the only writer and the
   * route just re-reads devices.list()/isConnected() on each event rather
   * than needing the event payload itself.
   */
  readonly events = new EventEmitter();
  constructor(readonly devices: RemoteComputerDeviceRegistry) {}
  private notifyChanged(): void { this.events.emit('changed'); }

  private releasePending(connection: Connection, requestId: string): Pending | undefined {
    const pending = connection.pending.get(requestId);
    if (!pending) return;
    connection.pending.delete(requestId);
    connection.seen.delete(requestId);
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener('abort', pending.onAbort);
    return pending;
  }

  /** A replacement socket owns the device immediately. Never leave calls to
   * its predecessor pending for the entire 180-second request timeout. */
  private retireConnection(deviceId: string, connection: Connection, error: string): void {
    clearTimeout(connection.expiry);
    for (const requestId of connection.pending.keys()) {
      this.releasePending(connection, requestId)?.reject(new Error(error));
    }
    if (this.connections.get(deviceId) === connection) this.connections.delete(deviceId);
  }

  handle(socket: WebSocket): void {
    let deviceId: string | undefined;
    // Keep automatic registration without allowing idle, unverified sockets forever.
    const helloDeadline = setTimeout(() => socket.terminate(), 30_000);
    helloDeadline.unref();
    const reject = (reason: string) => { socket.close(1008, reason); };
    socket.on('message', raw => {
      let message: unknown;
      try { message = JSON.parse(raw.toString()); } catch { reject('invalid JSON'); return; }
      if (!isRemoteCuaMessage(message)) { reject('unsupported protocol'); return; }
      if (message.type === 'hello') {
        if (deviceId) { reject('invalid hello'); return; }
        try {
          let identity: { id: string }; let credential: string | undefined; let pendingApproval = false;
          // A stored credential, when present, is tried first even if a
          // --pair token was also sent: a healthy existing credential should
          // just reconnect, not waste a freshly-issued token. The token (if
          // any) only gets consumed as a fallback, when the stored
          // credential turns out to be dead (removed/revoked) - this is
          // exactly the case that silently dropped a user-supplied --pair
          // token before: the companion only ever sent the token on a
          // *first-ever* hello, so a dead stored credential made it stop
          // sending the token at all, and the fresh token the user had just
          // typed in went completely unused.
          let authenticated: { id: string } | undefined;
          if (message.deviceId && message.credential) {
            try {
              authenticated = this.devices.authenticate(message.deviceId, message.credential);
            } catch (error) {
              if (error instanceof Error && error.message === 'not-yet-approved') {
                // A real, still-registered credential that just can't
                // dispatch calls yet - keep the connection alive, not a
                // dead-end rejection that tells the user to re-pair.
                authenticated = { id: message.deviceId }; pendingApproval = true;
              } else if (!(error instanceof Error && error.message === 'device-not-registered')) {
                throw error;
              }
              if (message.deviceId && this.devices.wasNativeEnrollmentId(message.deviceId)) {
                // Rotating a native installation's bearer invalidates the old
                // secret immediately. It must never be able to auto-register
                // an ownerless fallback device during the restart window.
                throw new Error('device-not-registered');
              }
              // device-not-registered falls through to the pairingToken /
              // registerUnattended branches below instead of rejecting.
            }
          }
          if (authenticated) {
            identity = authenticated;
          } else if (message.pairingToken) {
            // A manually-issued token already is the approval step (it had
            // to be copied out of this server's own Settings page), so this
            // device starts enabled and is never pendingApproval - unlike
            // the no-token branch below, which never proved that.
            const paired = this.devices.consumePairing(message.pairingToken, message.deviceName ?? '', message.os ?? '');
            identity = paired.device; credential = paired.credential;
            socket.send(JSON.stringify({ type: 'paired', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION, deviceId: identity.id, credential }));
          } else {
            // No pairing token and no usable stored credential: either the
            // companion's very first run with only --server, or a run whose
            // stored credential was wiped after a prior removal/revoke.
            // Registers a brand-new disabled device instead of requiring a
            // token copied from Settings first - approval still gates it
            // exactly like a token pairing does, this only skips the
            // token-copying step, not the trust gate.
            const registered = this.devices.registerUnattended(message.deviceName ?? '', message.os ?? '');
            identity = registered.device; credential = registered.credential; pendingApproval = true;
            socket.send(JSON.stringify({ type: 'paired', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION, deviceId: identity.id, credential }));
          }
          const old = this.connections.get(identity.id);
          if (old) {
            this.retireConnection(identity.id, old, 'Remote computer reconnected.');
            try { old.socket.close(4001, 'reconnected'); } catch { /* already closed */ }
          }
          deviceId = identity.id;
          clearTimeout(helloDeadline);
          const grant = this.devices.connectionGrant(deviceId);
          if (!grant) { reject('expired credential'); return; }
          const connection: Connection = {
            socket, pending: new Map(), seen: new Set(), grantHash: grant.hash, pendingApproval,
          };
          this.connections.set(deviceId, connection);
          if (grant.remaining !== undefined) {
            connection.expiry = setTimeout(() => {
              if (this.connections.get(identity.id) === connection) this.disconnect(identity.id);
            }, grant.remaining);
            connection.expiry.unref();
          }
          socket.send(JSON.stringify({
            type: 'pong', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION,
            ...(pendingApproval ? { pendingApproval: true } : {}),
          }));
          this.notifyChanged();
        } catch (error) { reject(error instanceof Error ? error.message : 'authentication failed'); }
        return;
      }
      if (!deviceId) { reject('hello required'); return; }
      const connection = this.connections.get(deviceId);
      if (!connection || connection.socket !== socket) { reject('stale connection'); return; }
      const grant = this.devices.connectionGrant(deviceId);
      if (!grant || grant.hash !== connection.grantHash || (!grant.enabled && !connection.pendingApproval)) {
        this.disconnect(deviceId);
        return;
      }
      if (connection.pendingApproval && message.type !== 'ping') return;
      if (message.type === 'readiness') {
        this.devices.update(deviceId, { readiness: message.readiness });
        this.notifyChanged();
      } else if (message.type === 'computer.result') {
        if (message.deviceId !== deviceId || !message.requestId) { reject('device mismatch'); return; }
        const pending = connection.pending.get(message.requestId);
        if (!pending) return; // Late result after cancellation/timeout is harmless.
        this.releasePending(connection, message.requestId);
        if (message.error) pending.reject(new Error(message.error));
        else pending.resolve(message.result);
      } else if (message.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION,
          ...(connection.pendingApproval ? { pendingApproval: true } : {}),
        }));
      }
    });
    const transportClosed = () => {
      clearTimeout(helloDeadline);
      if (!deviceId || this.connections.get(deviceId)?.socket !== socket) return;
      const connection = this.connections.get(deviceId)!;
      this.retireConnection(deviceId, connection, 'Remote computer disconnected.');
      this.notifyChanged();
    };
    // ws emits error before close for some TLS/proxy failures. A socket with
    // no error listener can crash the Node server instead of merely retiring
    // this connection and its in-flight requests.
    socket.on('error', transportClosed);
    socket.once('close', transportClosed);
  }

  async call(deviceId: string, appSessionId: string, tool: ComputerTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new Error('Remote computer request cancelled.');
    const device = this.devices.dispatchable(deviceId);
    const connection = this.connections.get(deviceId);
    if (!connection || connection.socket.readyState !== connection.socket.OPEN) throw new Error('Remote computer is offline.');
    if (connection.pendingApproval || connection.grantHash !== device.credentialHash) {
      throw new Error('Remote computer approval or credential changed.');
    }
    if (!isAgentDesktopSafeTool(tool) && !isLocalMachineTool(tool)) throw new Error('Unreviewed computer tool.');
    // Desktop tools and the opt-in local machine tools have separate policies;
    // the companion enforces the --shell boundary again on its side.
    const guarded = isLocalMachineTool(tool) ? guardLocalMachineCall(tool, args) : guardAgentDesktopCall(tool, args);
    const requestId = randomUUID();
    const deadline = Date.now() + REMOTE_CALL_TIMEOUT_MS;
    if (connection.seen.has(requestId)) throw new Error('Duplicate remote computer request.');
    connection.seen.add(requestId);
    const request: RemoteCuaComputerRequest = {
      type: 'computer.request', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION, requestId, deviceId, appSessionId,
      // `guardAgentDesktopCall`/`guardLocalMachineCall` return the canonical
      // `{ tool, arguments }` envelope, not the argument record itself. Sending
      // the envelope as `arguments` made every remote tool call arrive as
      // `{ tool, arguments }`, which agent-desktop rejects with "Unknown
      // argument 'arguments'" - a failure that only showed up over a real
      // companion, never against the in-process transport.
      tool, arguments: guarded.arguments, deadline,
    };
    return new Promise<unknown>((resolve, reject) => {
      const finish = (error: Error) => {
        if (!this.releasePending(connection, requestId)) return;
        try { connection.socket.send(JSON.stringify({ type: 'cancel', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION, requestId, deviceId })); } catch { /* disconnected */ }
        reject(error);
      };
      const timer = setTimeout(() => finish(new Error('Remote computer request timed out.')), REMOTE_CALL_TIMEOUT_MS);
      // A call in flight must not be the reason the process cannot shut down;
      // the deadline still fires while the server is running.
      timer.unref();
      const onAbort = () => finish(new Error('Remote computer request cancelled.'));
      connection.pending.set(requestId, { resolve, reject, timer, signal, onAbort });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      try {
        connection.socket.send(JSON.stringify(request));
      } catch {
        finish(new Error('Remote computer disconnected before dispatch.'));
      }
    });
  }

  disconnect(deviceId: string, reason: 'revoked' | 'disabled' = 'revoked'): void {
    const connection = this.connections.get(deviceId);
    if (!connection) return;
    // A revoked device must not retain an in-flight response that completes
    // after the owner has withdrawn access, even if close delivery is delayed.
    this.retireConnection(deviceId, connection, `Remote computer ${reason}.`);
    try { connection.socket.send(JSON.stringify({ type: 'disconnect', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION, reason })); } catch { /* already disconnected */ }
    try { connection.socket.close(4003, reason); } catch { /* already disconnected */ }
    this.notifyChanged();
  }
  /** Lets routes outside this class (PATCH/DELETE/pairings) report a device-list mutation without duplicating this emitter. */
  notifyDevicesChanged(): void { this.notifyChanged(); }
  /**
   * Pushes a live notification to an already-connected device the instant
   * it is Trusted - a no-op if the device is not currently connected, since
   * its next hello will see the already-enabled record and skip the
   * pending state entirely with no notification needed.
   */
  notifyApproved(deviceId: string): void {
    const connection = this.connections.get(deviceId);
    if (!connection || connection.socket.readyState !== connection.socket.OPEN) return;
    const grant = this.devices.connectionGrant(deviceId);
    if (!grant?.enabled || grant.hash !== connection.grantHash) return;
    connection.pendingApproval = false;
    connection.socket.send(JSON.stringify({ type: 'approved', protocolVersion: REMOTE_CUA_PROTOCOL_VERSION }));
  }
  readiness(deviceId: string): RemoteCuaReadiness | undefined {
    return this.devices.list().find(device => device.id === deviceId)?.readiness;
  }
  /** True only while this device has a live, authenticated socket. */
  isConnected(deviceId: string): boolean {
    const connection = this.connections.get(deviceId);
    return Boolean(connection) && connection!.socket.readyState === connection!.socket.OPEN;
  }
}
