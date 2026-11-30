import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const worker = readFileSync(new URL('../../../../public/sw.js', import.meta.url), 'utf8');

async function receivePush(ack: boolean | null, clientOpen = true) {
  let handler: ((event: { data: { json: () => unknown }; waitUntil: (promise: Promise<unknown>) => void }) => void) | undefined;
  let shown: { title: string; options: Record<string, unknown> } | undefined;
  let forwarded = 0;
  const client = { focused: true, postMessage: (message: { type: string; deadline: number }, ports: MessagePort[]) => {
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
  assert.ok(shown);
  return { shown, forwarded };
}

test('push silences the native alert only when one page handles the app sound', async () => {
  const result = await receivePush(true);
  assert.equal(result.forwarded, 1);
  assert.equal(result.shown.title, 'Ready');
  assert.equal(result.shown.options.body, 'Done');
  assert.equal(result.shown.options.silent, true);
});

test('closed, unavailable or unresponsive pages keep the native alert', async () => {
  for (const [ack, open] of [[false, true], [null, false], [null, true]] as const) {
    const result = await receivePush(ack, open);
    assert.equal(result.shown.options.silent, undefined);
  }
});
