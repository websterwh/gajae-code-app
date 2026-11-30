import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { AcpClient } from './acp-client.js';
import { createAcpHistory } from './acp-history.js';
import { registryCatalog, registryAgent } from './acp-registry.js';
import { binaryChoice, installBinary } from './acp-binary.js';

test('history persists bounded events and registry selections across store instances', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'acp-history-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createAcpHistory(directory);
  const record = { id: 'aabbccdd-1111-2222-3333-444444444444', owner: '1', agentId: 'test', cwd: '/workspace', remoteId: 'remote', seq: 1, eventBytes: 10, touched: Date.now(), events: [{ item: { seq: 1, kind: 'user', payload: { text: 'hello' } }, bytes: 10 }] };
  store.save({ ...record, client: { secret: 'not persisted' }, permissions: new Map() });
  store.saveAgents([{ id: 'test', command: 'npx', args: ['test@1.0.0'] }]);
  const restored = createAcpHistory(directory);
  assert.deepEqual(restored.list(), [record]);
  assert.equal(restored.listAgents()[0].id, 'test');
  restored.delete(record.id);
  assert.deepEqual(store.list(), []);
});

test('registry accepts pinned distributions only and rejects unsafe binary paths', () => {
  const catalog = registryCatalog({ agents: [
    { id: 'good', name: 'Good', version: '1.0.0', distribution: { npx: { package: '@test/agent@1.0.0', args: ['acp'] } } },
    { id: 'bad', name: 'Bad', version: '1.0.0', distribution: { npx: { package: 'https://example.com/install' } } },
  ] });
  assert.deepEqual(registryAgent(catalog[0], 'npx').args, ['--yes', '--', '@test/agent@1.0.0', 'acp']);
  assert.equal(catalog[1].choices.length, 0);
  const target = { archive: 'https://example.com/test.zip', sha256: 'a'.repeat(64), cmd: './agent' };
  assert.equal(binaryChoice({ 'linux-x86_64': target }, 'linux', 'x64').archiveType, 'zip');
  assert.equal(binaryChoice({ 'linux-x86_64': { ...target, cmd: '../agent' } }, 'linux', 'x64'), null);
  assert.equal(binaryChoice({ 'linux-x86_64': { ...target, sha256: '' } }, 'linux', 'x64'), null);
});

test('binary installer rejects checksum mismatch before extraction', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'acp-binary-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(installBinary({ id: 'test', name: 'Test', version: '1.0.0' }, { package: 'https://example.com/test.zip', sha256: 'a'.repeat(64), archiveType: 'zip', cmd: './agent', args: [] }, directory, async () => new Response('not an archive')), /checksum mismatch/);
});

test('verified ZIP installs executable and rejects traversal members', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'acp-zip-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const zip = path.join(directory, 'fixture.zip');
  const makeZip = (member) => {
    const result = spawnSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr(sys.argv[2],"hello"); z.close()', zip, member]);
    assert.equal(result.status, 0);
  };
  const install = async () => {
    const bytes = await readFile(zip);
    const choice = { package: 'https://example.com/test.zip', sha256: createHash('sha256').update(bytes).digest('hex'), archiveType: 'zip', cmd: './agent', args: [] };
    return installBinary({ id: 'test', name: 'Test', version: '1.0.0' }, choice, path.join(directory, 'installed'), async () => new Response(bytes));
  };
  makeZip('agent');
  const agent = await install();
  assert.equal(await readFile(agent.command, 'utf8'), 'hello');
  makeZip('../escaped');
  await assert.rejects(install(), /extraction failed/);
});

const mockV2 = String.raw`
const readline = require('node:readline');
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    if (msg.params.protocolVersion !== 2) process.exit(2);
    send({ id: msg.id, result: { protocolVersion: 2, info: { name: 'mock', version: '1' }, capabilities: { session: {} } } });
  } else if (msg.method === 'session/new') {
    send({ id: msg.id, result: { sessionId: 'v2' } });
  } else if (msg.method === 'session/prompt') {
    send({ id: msg.id, result: { messageId: 'user-1' } });
    send({ method: 'session/update', params: { sessionId: 'v2', update: { sessionUpdate: 'state_update', state: 'running' } } });
    setTimeout(() => send({ method: 'session/update', params: { sessionId: 'v2', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } } }), 30);
  }
});
`;

test('v2 prompt acknowledgment does not complete the turn before idle notification', async (t) => {
  const states = [];
  const client = new AcpClient({ command: process.execPath, args: ['-e', mockV2], protocolVersion: 2, timeoutMs: 3000, onUpdate: (event) => states.push(event.update.state) });
  t.after(() => client.close());
  const info = await client.initialize();
  assert.equal(info.protocolVersion, 2);
  const session = await client.newSession(process.cwd());
  const result = await client.prompt(session.sessionId, 'hello');
  assert.deepEqual(states, ['running', 'idle']);
  assert.equal(result.stopReason, 'end_turn');
});
