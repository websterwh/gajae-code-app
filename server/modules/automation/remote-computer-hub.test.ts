import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { RemoteComputerHub } from './remote-computer-hub.js';
import { RemoteComputerDeviceRegistry } from './remote-computer-devices.js';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => { values.set(key, value); },
  };
}

/**
 * A hub with one dispatchable device and a recording socket standing in for a
 * live companion connection. This is the seam the companion's own logs exposed:
 * every remote call reached agent-desktop as `{"arguments": {...}}`, because the
 * hub forwarded the `{ tool, arguments }` guard envelope instead of the argument
 * record, and nothing in the suite looked at what actually went over the wire.
 */
function connected() {
  const devices = new RemoteComputerDeviceRegistry(memoryStorage());
  const registered = devices.registerUnattended('laptop', 'macos x86_64');
  devices.update(registered.device.id, { enabled: true });
  const hub = new RemoteComputerHub(devices);
  const peer = fakePeer();
  hub.handle(peer as never);
  peer.receive({ type: 'hello', protocolVersion: 1, deviceId: registered.device.id, credential: registered.credential });
  const sent = peer.sent;
  sent.length = 0;
  return { hub, deviceId: registered.device.id, sent };
}

test('a remote call carries the argument record, never the guard envelope', async () => {
  const { hub, deviceId, sent } = connected();
  const pending = hub.call(deviceId, 'session', 'desktop_launch', { app: 'Safari', activate: true });
  pending.catch(() => {});

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.type, 'computer.request');
  assert.equal(sent[0]?.tool, 'desktop_launch');
  assert.deepEqual(sent[0]?.arguments, { app: 'Safari', activate: true });

  const requestId = String(sent[0]?.requestId);
  const internals = hub as unknown as { connections: Map<string, { pending: Map<string, { resolve: (value: unknown) => void }> }> };
  internals.connections.get(deviceId)?.pending.get(requestId)?.resolve({ ok: true });
  await pending;
});

test('a tool that accepts no arguments sends an empty record, not itself', async () => {
  const { hub, deviceId, sent } = connected();
  const pending = hub.call(deviceId, 'session', 'desktop_status', {});
  pending.catch(() => {});

  assert.deepEqual(sent[0]?.arguments, {});

  const requestId = String(sent[0]?.requestId);
  const internals = hub as unknown as { connections: Map<string, { pending: Map<string, { resolve: (value: unknown) => void }> }> };
  internals.connections.get(deviceId)?.pending.get(requestId)?.resolve({});
  await pending;
});

test('a policy-denied call never reaches the companion', async () => {
  const { hub, deviceId, sent } = connected();
  await assert.rejects(hub.call(deviceId, 'session', 'desktop_launch', { app_name: 'Safari' }), /does not document an argument named "app_name"/u);
  assert.deepEqual(sent, []);
});

test('a rotated or revoked native device cannot reconnect as an ownerless unattended device', () => {
  const registry = new RemoteComputerDeviceRegistry(memoryStorage());
  const id = randomUUID();
  const access = randomBytes(32).toString('base64url');
  const renewal = randomBytes(32).toString('base64url');
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const owner = { issuer: 'https://identity.example', sub: 'owner' };
  registry.enrollNativeHashed(owner, {
    id, name: 'Laptop', os: 'linux', credentialHash: hash(access),
    renewalHash: hash(renewal), policyHash: 'policy',
    identity: { sub: 'owner', email: 'owner@example.test' },
  });
  const connectWithStaleAccess = () => {
    const hub = new RemoteComputerHub(registry);
    const socket = Object.assign(new EventEmitter(), {
      sent: [] as unknown[],
      closed: null as null | { code: number; reason: string },
      send(payload: string) { this.sent.push(JSON.parse(payload) as unknown); },
      close(code: number, reason: string) { this.closed = { code, reason }; },
      terminate() { this.close(1008, 'timeout'); },
    });
    hub.handle(socket as never);
    socket.emit('message', Buffer.from(JSON.stringify({
      type: 'hello', protocolVersion: 1, deviceId: id,
      credential: access, deviceName: 'Laptop', os: 'linux',
    })));
    return socket;
  };
  const nextAccess = randomBytes(32).toString('base64url');
  const nextRenewal = randomBytes(32).toString('base64url');
  assert.ok(registry.renewNative(id, renewal, {
    credential: hash(nextAccess), renewalCredential: hash(nextRenewal), policyHash: 'policy',
  }));
  assert.deepEqual(connectWithStaleAccess().closed, { code: 1008, reason: 'device-not-registered' });
  assert.equal(registry.list().length, 1, 'rotated device did not create a separate unowned registration');
  registry.revoke(id);
  assert.deepEqual(connectWithStaleAccess().closed, { code: 1008, reason: 'device-not-registered' });
  assert.equal(registry.list().length, 0, 'revoked installation remains revoked');
});

function fakePeer() {
  const emitter = new EventEmitter();
  const peer = Object.assign(emitter, {
    readyState: 1,
    OPEN: 1,
    sent: [] as Array<Record<string, unknown>>,
    send(payload: string) { this.sent.push(JSON.parse(payload) as Record<string, unknown>); },
    close(_code?: number, _reason?: string) { this.readyState = 3; emitter.emit('close'); },
    terminate() { this.close(); },
    receive(message: Record<string, unknown>) { emitter.emit('message', Buffer.from(JSON.stringify(message))); },
  });
  return peer;
}

test('reconnection fails pending calls immediately and routes the next call only to the new socket', async () => {
  const devices = new RemoteComputerDeviceRegistry(memoryStorage());
  const enrolled = devices.registerUnattended('reconnect-test', 'macos');
  devices.update(enrolled.device.id, { enabled: true });
  const hub = new RemoteComputerHub(devices);
  const hello = { type: 'hello', protocolVersion: 1, deviceId: enrolled.device.id, credential: enrolled.credential };
  const first = fakePeer();
  hub.handle(first as never);
  first.receive(hello);
  assert.equal(hub.isConnected(enrolled.device.id), true);
  const stale = hub.call(enrolled.device.id, 'session-1', 'desktop_status', {});
  const second = fakePeer();
  hub.handle(second as never);
  second.receive(hello);
  await assert.rejects(stale, /reconnected/iu);
  assert.equal(first.readyState, 3);
  assert.equal(hub.isConnected(enrolled.device.id), true);
  const next = hub.call(enrolled.device.id, 'session-2', 'desktop_status', {});
  const dispatched = second.sent.find(message => message.type === 'computer.request');
  assert.ok(dispatched, 'new calls are sent only on replacement connection');
  assert.equal(first.sent.filter(message => message.type === 'computer.request').length, 1);
  second.receive({ type: 'computer.result', protocolVersion: 1, deviceId: enrolled.device.id,
    requestId: dispatched.requestId, result: { ready: true } });
  assert.deepEqual(await next, { ready: true });
});

test('revocation rejects in-flight work even when the closing socket does not send a close event', async () => {
  const { hub, deviceId, sent } = connected();
  const pending = hub.call(deviceId, 'session', 'desktop_status', {});
  hub.disconnect(deviceId, 'revoked');
  await assert.rejects(pending, /revoked/iu);
  assert.equal(hub.isConnected(deviceId), false);
  assert.equal(sent.some(value => value.type === 'disconnect'), true);
});

test('pre-aborted work and failed sends never leave ghost requests in the hub', async () => {
  const { hub, deviceId, sent } = connected();
  const signal = new AbortController();
  signal.abort();
  await assert.rejects(hub.call(deviceId, 'session', 'desktop_status', {}, signal.signal), /cancelled/iu);
  assert.equal(sent.length, 0);

  const connection = (hub as unknown as { connections: Map<string, {
    socket: { send: (payload: string) => void }; pending: Map<string, unknown>; seen: Set<string>;
  }> }).connections.get(deviceId)!;
  connection.socket.send = () => { throw new Error('websocket stopped'); };
  await assert.rejects(hub.call(deviceId, 'session', 'desktop_status', {}), /disconnected/iu);
  assert.equal(connection.pending.size, 0);
  assert.equal(connection.seen.size, 0);
});


test('WebSocket transport errors retire pending requests instead of propagating an unhandled event', async () => {
  const devices = new RemoteComputerDeviceRegistry(memoryStorage());
  const enrolled = devices.registerUnattended('error-test', 'linux');
  devices.update(enrolled.device.id, { enabled: true });
  const hub = new RemoteComputerHub(devices);
  const peer = fakePeer();
  hub.handle(peer as never);
  peer.receive({ type: 'hello', protocolVersion: 1, deviceId: enrolled.device.id, credential: enrolled.credential });
  const inFlight = hub.call(enrolled.device.id, 'session', 'desktop_status', {});
  peer.emit('error', new Error('TLS disconnect'));
  await assert.rejects(inFlight, /disconnected/iu);
  assert.equal(hub.isConnected(enrolled.device.id), false);
  peer.emit('close');
  peer.emit('error', new Error('late transport close'));
  assert.equal(hub.isConnected(enrolled.device.id), false);
});

test('unapproved heartbeats never grant approval or publish readiness', () => {
  const devices = new RemoteComputerDeviceRegistry(memoryStorage());
  const hub = new RemoteComputerHub(devices);
  const peer = fakePeer();
  hub.handle(peer as never);
  peer.receive({ type: 'hello', protocolVersion: 1, deviceName: 'pending', os: 'macos' });
  const id = devices.list()[0]!.id;
  peer.receive({ type: 'ping', protocolVersion: 1 });
  assert.equal(peer.sent.at(-1)?.pendingApproval, true);
  peer.receive({ type: 'readiness', protocolVersion: 1, readiness: { safeTools: ['local_exec'] } });
  assert.equal(hub.readiness(id), undefined);
  devices.update(id, { enabled: true });
  hub.notifyApproved(id);
  peer.receive({ type: 'ping', protocolVersion: 1 });
  assert.equal(peer.sent.at(-1)?.pendingApproval, undefined);
  peer.close();
});

test('live socket cannot complete in-flight work after access expiry', async () => {
  let now = Date.now();
  const devices = new RemoteComputerDeviceRegistry(memoryStorage(), () => now);
  const hub = new RemoteComputerHub(devices);
  const id = randomUUID();
  const access = randomBytes(32).toString('base64url');
  const enrolled = devices.enrollNativeHashed({ issuer: 'https://id.example', sub: 'owner' }, {
    id, name: 'laptop', os: 'macos', credentialHash: createHash('sha256').update(access).digest('hex'),
    renewalHash: 'f'.repeat(64), policyHash: 'policy', identity: { sub: 'owner', email: 'test@example.com' },
  });
  const peer = fakePeer();
  hub.handle(peer as never);
  peer.receive({ type: 'hello', protocolVersion: 1, deviceId: id, credential: access });
  const call = hub.call(id, 'test', 'desktop_status', {});
  now = enrolled!.device.accessExpiresAt!;
  peer.receive({ type: 'computer.result', protocolVersion: 1, deviceId: id, requestId: peer.sent.at(-1)?.requestId, result: 'late' });
  await assert.rejects(call, /expired|revoked|unavailable/u);
  assert.equal(hub.isConnected(id), false);
});
