import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AcpClient } from './acp-client.js';

const mock = String.raw`
const readline = require('node:readline');
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
let pending;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => send({ id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: false } });
      break;
    case 'session/new':
      if (msg.params.mcpServers.length) process.exit(2);
      reply({ sessionId: 'mock-session' });
      break;
    case 'session/prompt': {
      pending = msg.id;
      const text = msg.params.prompt[0].text;
      if (text === 'crash') process.exit(3);
      if (text === 'malformed') { process.stdout.write('not JSON\n'); break; }
      if (text === 'wait') {
        send({ method: 'session/update', params: { sessionId: 'mock-session', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'working' } } } });
        break;
      }
      if (text === 'permission') {
        send({ id: 'permission-1', method: 'session/request_permission', params: { sessionId: 'mock-session', toolCall: { toolCallId: 'tool-1' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] } });
        break;
      }
      const update = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'mock-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello 🌍' } } } }) + '\n';
      const bytes = Buffer.from(update);
      const split = bytes.indexOf(Buffer.from('🌍')) + 1;
      process.stdout.write(bytes.subarray(0, split));
      setTimeout(() => { process.stdout.write(bytes.subarray(split)); reply({ stopReason: 'end_turn' }); }, 5);
      break;
    }
    case 'session/cancel':
      send({ id: pending, result: { stopReason: 'cancelled' } });
      break;
    default:
      if (msg.id === 'permission-1') {
        send({ id: pending, result: { stopReason: msg.result.outcome.outcome === 'selected' ? 'end_turn' : 'cancelled' } });
      }
  }
});
`;

function client(t, options = {}) {
  const instance = new AcpClient({ command: process.execPath, args: ['-e', mock], timeoutMs: 3000, ...options });
  t.after(() => instance.close());
  return instance;
}

async function session(instance) {
  const info = await instance.initialize();
  assert.equal(info.protocolVersion, 1);
  assert.equal(info.agentCapabilities.loadSession, false);
  const result = await instance.newSession(process.cwd());
  return result.sessionId;
}

test('negotiates capabilities and streams a split UTF-8 frame', { timeout: 15_000 }, async (t) => {
  const updates = [];
  const instance = client(t, { onUpdate: (update) => updates.push(update) });
  const id = await session(instance);
  assert.deepEqual(await instance.prompt(id, 'hello'), { stopReason: 'end_turn' });
  assert.equal(updates[0].update.content.text, 'hello 🌍');
});

test('cancels a running prompt and rejects concurrent prompts on the same session', { timeout: 15_000 }, async (t) => {
  let ready;
  const update = new Promise((resolve) => { ready = resolve; });
  const instance = client(t, { onUpdate: ready });
  const id = await session(instance);
  const pending = instance.prompt(id, 'wait');
  await update;
  await assert.rejects(instance.prompt(id, 'second'), /pending prompt/);
  instance.cancel(id);
  assert.deepEqual(await pending, { stopReason: 'cancelled' });
});

test('permissions fail closed without a handler', { timeout: 15_000 }, async (t) => {
  const instance = client(t);
  const id = await session(instance);
  assert.deepEqual(await instance.prompt(id, 'permission'), { stopReason: 'cancelled' });
});

test('only an offered permission option may be selected', { timeout: 15_000 }, async (t) => {
  const instance = client(t, { onPermission: () => 'not-offered' });
  const id = await session(instance);
  assert.deepEqual(await instance.prompt(id, 'permission'), { stopReason: 'cancelled' });
});

test('explicit permission selection is forwarded', { timeout: 15_000 }, async (t) => {
  const instance = client(t, { onPermission: (request) => request.options[0].optionId });
  const id = await session(instance);
  assert.deepEqual(await instance.prompt(id, 'permission'), { stopReason: 'end_turn' });
});

test('process exit rejects an outstanding prompt', { timeout: 15_000 }, async (t) => {
  const instance = client(t);
  const id = await session(instance);
  await assert.rejects(instance.prompt(id, 'crash'), /exited/);
});

test('invalid protocol output rejects an outstanding prompt', { timeout: 15_000 }, async (t) => {
  const instance = client(t);
  const id = await session(instance);
  await assert.rejects(instance.prompt(id, 'malformed'), /Invalid ACP protocol/);
});

test('initialization timeout closes an unresponsive agent', { timeout: 15_000 }, async (t) => {
  const instance = new AcpClient({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 100 });
  t.after(() => instance.close());
  await assert.rejects(instance.initialize(), /timed out/);
});

test('rejects an unsupported negotiated protocol version', { timeout: 15_000 }, async (t) => {
  const instance = new AcpClient({ command: process.execPath, args: ['-e', mock.replace('protocolVersion: 1', 'protocolVersion: 2')] });
  t.after(() => instance.close());
  await assert.rejects(instance.initialize(), /Unsupported ACP protocol version/);
});
