import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type { WebSocket } from 'ws';

import { PhoneControlHub } from './phone-control.js';

class FakePhone extends EventEmitter {
  readyState = 1;
  sent: Array<{ type: string; id: string; sessionId?: string; action?: { action: string } }> = [];
  closeCode: number | undefined;
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close(code?: number) { this.closeCode = code; this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
  answer(index: number, reply: object) {
    this.emit('message', Buffer.from(JSON.stringify({ id: this.sent[index].id, ...reply })));
  }
}

const connect = (hub: PhoneControlHub) => {
  const phone = new FakePhone();
  hub.handle(phone as unknown as WebSocket);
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
