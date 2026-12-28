import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const worker = readFileSync(new URL('../../../../public/sw.js', import.meta.url), 'utf8');

async function receivePush(ack: boolean | null, clientOpen = true, focused = true) {
  let handler: ((event: { data: { json: () => unknown }; waitUntil: (promise: Promise<unknown>) => void }) => void) | undefined;
  let shown: { title: string; options: Record<string, unknown> } | undefined;
  let forwarded = 0;
  const client = { focused, visibilityState: focused ? 'visible' : 'hidden', postMessage: (message: { type: string; deadline: number }, ports: MessagePort[]) => {
    assert.equal(message.type, 'notification:sound');
    assert.ok(message.deadline > Date.now());
    forwarded += 1;
    if (ack !== null) ports[0].postMessage(ack);
    ports[0].close();
  } };
  runInNewContext(worker, {
    self: {
      addEventListener: (name: string, callback: typeof handler) => { if (name === 'push') handler = callback; },
      clients: { matchAll: async () => clientOpen ? [client] : [] },
      registration: { showNotification: async (title: string, options: Record<string, unknown>) => { shown = { title, options }; } },
    },
    MessageChannel, setTimeout, clearTimeout,
  });
  let pending: Promise<unknown> | undefined;
  assert.ok(handler);
  handler({ data: { json: () => ({ title: 'Ready', body: 'Done', data: { sessionId: 'one' } }) }, waitUntil: promise => { pending = promise; } });
  await pending;
  return { shown, forwarded };
}

test('push suppresses native notification when a window is focused and still notifies for app sound', async () => {
  const result = await receivePush(true, true, true);
  assert.equal(result.forwarded, 1);
  assert.equal(result.shown, undefined);
});

test('background open page silences the native alert only when it handles the app sound', async () => {
  const handled = await receivePush(true, true, false);
  assert.equal(handled.forwarded, 1);
  assert.ok(handled.shown);
  assert.equal(handled.shown.title, 'Ready');
  assert.equal(handled.shown.options.body, 'Done');
  assert.equal(handled.shown.options.silent, true);
});

test('closed, unavailable or unresponsive background pages keep the native alert', async () => {
  for (const [ack, open] of [[false, true], [null, false], [null, true]] as const) {
    const result = await receivePush(ack, open, false);
    assert.ok(result.shown);
    assert.equal(result.shown.options.silent, undefined);
  }
});
