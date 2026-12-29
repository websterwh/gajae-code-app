import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import test from 'node:test';

import type { WebSocket } from 'ws';

import { PhoneControlHub } from './phone-control.js';

class FakePhone extends EventEmitter {
  readyState = 1;
  sent: Array<{
    type: string;
    id?: string;
    streamId?: string;
    port?: number;
    data?: string;
    sessionId?: string;
    runId?: string;
    action?: { action: string };
  }> = [];
  closeCode: number | undefined;
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close(code?: number) { this.closeCode = code; this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
  answer(index: number, reply: object) {
    this.emit('message', Buffer.from(JSON.stringify({ id: this.sent[index].id, ...reply })));
  }
}

const connect = (hub: PhoneControlHub, onDemand = false) => {
  const phone = new FakePhone();
  hub.handle(phone as unknown as WebSocket, onDemand);
  return phone;
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('status reports the connection and actions need a phone', async () => {
  const hub = new PhoneControlHub();
  assert.deepEqual(await hub.run('one', { action: 'status' }), { connected: false });
  await assert.rejects(hub.run('one', { action: 'home' }), /No phone is connected/);
  connect(hub);
  assert.deepEqual(await hub.run('one', { action: 'status' }), { connected: true });
});

test('actions from different sessions run one at a time and survive a refusal', async () => {
  const hub = new PhoneControlHub();
  const phone = connect(hub);
  const first = hub.run('phone-session', { action: 'home' });
  const second = hub.run('computer-session', { action: 'screen' });
  await tick();
  assert.equal(phone.sent.length, 1);
  assert.equal(phone.sent[0].sessionId, 'phone-session');
  phone.answer(0, { ok: false, error: 'Denied' });
  await assert.rejects(first, /Denied/);
  await tick();
  assert.equal(phone.sent[1].sessionId, 'computer-session');
  phone.answer(1, { ok: true, result: { text: 'Home' } });
  assert.deepEqual(await second, { text: 'Home' });
});

test('a disconnect or a replacement fails the running action', async () => {
  const hub = new PhoneControlHub();
  const old = connect(hub);
  const replaced = hub.run('one', { action: 'home' });
  await tick();
  const current = connect(hub);
  await assert.rejects(replaced, /replaced/);
  assert.equal(old.closeCode, 4000);
  assert.deepEqual(await hub.run('one', { action: 'status' }), { connected: true });
  const stopped = hub.run('one', { action: 'home' });
  await tick();
  current.close();
  await assert.rejects(stopped, /stopped/);
});

test('a locked phone is reported as locked until it reconnects', async () => {
  const hub = new PhoneControlHub();
  const phone = connect(hub);
  phone.readyState = 3;
  phone.emit('close', 4001);
  assert.deepEqual(await hub.run('one', { action: 'status' }), { connected: false, locked: true });
  await assert.rejects(hub.run('one', { action: 'home' }), /locked/);
  connect(hub);
  assert.deepEqual(await hub.run('one', { action: 'status' }), { connected: true });
});

test('an action wakes the phone, and the last session to finish releases it', async () => {
  const hub = new PhoneControlHub();
  let wakes = 0;
  hub.configureWaker({ available: () => true, wake: async () => { wakes += 1; return true; } });
  assert.deepEqual(await hub.run('one', { action: 'status' }), { connected: false, connectsOnDemand: true });
  assert.equal(wakes, 0, 'asking for the status does not wake the phone');
  const first = hub.run('one', { action: 'home' });
  await tick();
  assert.equal(wakes, 1);
  const phone = connect(hub, true);
  await tick();
  phone.answer(0, { ok: true });
  await first;
  const second = hub.run('two', { action: 'screen' });
  await tick();
  phone.answer(1, { ok: true });
  await second;
  assert.equal(wakes, 1, 'a connected phone is not woken again');
  hub.release('one');
  hub.release('never-used-the-phone');
  assert.equal(phone.sent.length, 2, 'another session still uses the phone');
  hub.release('two');
  assert.deepEqual(phone.sent[2], { type: 'release' });
});

test('a stalled push cannot block another run or deliver actions after release', async () => {
  const hub = new PhoneControlHub(1000, 30);
  hub.configureWaker({ available: () => true, wake: () => new Promise(() => {}) });
  await assert.rejects(hub.run('one', { action: 'screen' }), /No phone/);
  hub.release('one');
  const action = hub.run('two', { action: 'home' });
  await tick();
  hub.release('two');
  await assert.rejects(action, /session ended/);
  const late = connect(hub, true);
  assert.deepEqual(late.sent, [{ type: 'release' }]);
  assert.deepEqual(await hub.run('three', { action: 'status' }), { connected: false, connectsOnDemand: true });
});

test('a phone that cannot be woken stays connected', async () => {
  const hub = new PhoneControlHub();
  const phone = connect(hub);
  const action = hub.run('one', { action: 'home' });
  await tick();
  phone.answer(0, { ok: true });
  await action;
  hub.release('one');
  assert.equal(phone.sent.length, 1);
  const next = hub.run('one', { action: 'screen' });
  await tick();
  assert.notEqual(phone.sent[0].runId, phone.sent[1].runId, 'approval cannot carry into another turn');
  phone.answer(1, { ok: true });
  await next;
});

test('waking stops at a timeout, a failed push or an abort, and tries again after a lock', async () => {
  const hub = new PhoneControlHub(1_000, 20);
  let reachable = true;
  let wakes = 0;
  hub.configureWaker({ available: () => true, wake: async () => { wakes += 1; return reachable; } });
  await assert.rejects(hub.run('one', { action: 'home' }), /No phone is connected/);
  reachable = false;
  await assert.rejects(hub.run('one', { action: 'home' }), /No phone is connected/);
  const controller = new AbortController();
  reachable = true;
  const aborted = hub.run('one', { action: 'home' }, controller.signal);
  await tick();
  controller.abort();
  await assert.rejects(aborted, /abort/i);

  const locked = hub.run('one', { action: 'home' });
  await tick();
  const phone = connect(hub, true);
  phone.readyState = 3;
  phone.emit('close', 4001);
  await assert.rejects(locked, /locked/);
  const before = wakes;
  const retried = hub.run('one', { action: 'home' });
  await tick();
  assert.equal(wakes, before + 1);
  const unlocked = connect(hub, true);
  await tick();
  unlocked.answer(0, { ok: true });
  await retried;
});

test('timeouts and aborts cancel the action on the phone', async () => {
  const hub = new PhoneControlHub(20);
  const phone = connect(hub);
  await assert.rejects(hub.run('one', { action: 'home' }), /in time/);
  assert.equal(phone.sent[1].type, 'cancel');
  assert.equal(phone.sent[1].id, phone.sent[0].id);
  const controller = new AbortController();
  const aborted = hub.run('one', { action: 'home' }, controller.signal);
  await tick();
  controller.abort();
  await assert.rejects(aborted, /cancelled/);
  assert.equal(phone.sent[3].type, 'cancel');
});

test('malformed frames close the phone socket', () => {
  const hub = new PhoneControlHub();
  const phone = connect(hub);
  phone.emit('message', Buffer.from('nope'));
  assert.equal(phone.closeCode, 1007);
});

test('adb tunnel relays loopback TCP streams bidirectionally over the phone socket', async () => {
  const hub = new PhoneControlHub();
  const status = await hub.startAdbTunnel({ listenPort: 0, targetPort: 5555 });
  const phone = connect(hub, true);
  assert.equal(status.running, true);
  assert.equal(status.host, '127.0.0.1');
  assert.equal(typeof status.listenPort, 'number');
  assert.equal(status.targetPort, 5555);
  assert.equal(hub.adbTunnelStatus().phoneConnected, true);

  const client = net.connect(status.listenPort!, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve);
      client.once('error', reject);
    });
    // Send bytes before adb.opened to verify pre-open buffering.
    client.write('CNXN');
    await tick();
    const openFrame = phone.sent.find((frame) => frame.type === 'adb.open');
    assert.ok(openFrame?.streamId);
    assert.equal(openFrame.port, 5555);
    assert.equal(phone.sent.filter((frame) => frame.type === 'adb.data').length, 0);

    phone.emit('message', Buffer.from(JSON.stringify({ type: 'adb.opened', streamId: openFrame.streamId })));
    await tick();
    const dataFrame = phone.sent.find((frame) => frame.type === 'adb.data');
    assert.equal(dataFrame?.streamId, openFrame.streamId);
    assert.equal(Buffer.from(dataFrame?.data ?? '', 'base64').toString('utf8'), 'CNXN');

    // Phone cannot be released while an ADB stream is active.
    hub.release('unused');
    assert.equal(phone.sent.filter((frame) => frame.type === 'release').length, 0);

    const received = new Promise<string>((resolve) => {
      client.once('data', (chunk) => resolve(chunk.toString('utf8')));
    });
    phone.emit('message', Buffer.from(JSON.stringify({
      type: 'adb.data',
      streamId: openFrame.streamId,
      data: Buffer.from('OKAY').toString('base64'),
    })));
    assert.equal(await received, 'OKAY');

    const closed = new Promise<void>((resolve) => client.once('close', () => resolve()));
    phone.emit('message', Buffer.from(JSON.stringify({ type: 'adb.close', streamId: openFrame.streamId })));
    await closed;
    await tick();
    assert.equal(hub.adbTunnelStatus().activeStreams, 0);
  } finally {
    client.destroy();
    const stopped = await hub.stopAdbTunnel();
    assert.equal(stopped.running, false);
    assert.equal(stopped.listenPort, null);
  }
});

test('an adb client wakes the phone, and is let go when the phone does not answer', async () => {
  const hub = new PhoneControlHub(1_000, 30);
  let wakes = 0;
  hub.configureWaker({ available: () => true, wake: async () => { wakes += 1; return true; } });
  const { listenPort } = await hub.startAdbTunnel();
  assert.equal(wakes, 0, 'starting the tunnel does not wake the phone');
  const unanswered = net.connect(listenPort!, '127.0.0.1');
  await new Promise<void>((resolve) => unanswered.once('close', () => resolve()));
  assert.equal(wakes, 1);
  assert.equal(hub.adbTunnelStatus().activeStreams, 0);

  const client = net.connect(listenPort!, '127.0.0.1');
  try {
    client.write('CNXN');
    while (wakes < 2) await tick();
    const phone = connect(hub, true);
    await tick();
    assert.deepEqual(phone.sent.map(({ type }) => type), ['adb.open']);
  } finally {
    client.destroy();
    await hub.stopAdbTunnel();
  }
});
