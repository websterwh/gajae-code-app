import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import express from 'express';

import { createAcpHistory } from './acp-history.js';
import { createAcpRouter } from './acp.routes.js';

test('regular ACP history retains identity, names, stars and events across reconnect and failed reconnect', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'acp-normal-'));
  const history = createAcpHistory(path.join(root, 'history'));
  let rejectLoad = false;
  let loads = 0;
  const acp = createAcpRouter({ root, history, agents: [{ id: 'agent', name: 'Agent', command: 'trusted', args: [] }], createClient: options => ({
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
    newSession: async () => ({ sessionId: 'remote' }),
    loadSession: async id => { loads++; assert.equal(id, 'remote'); if (rejectLoad) throw new Error('offline'); options.onUpdate({ update: { sessionUpdate: 'agent_message_chunk', content: { text: 'replayed old answer' } } }); return { sessionId: id }; },
    prompt: async (_id, text) => { options.onUpdate({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply:' + text } } }); return { stopReason: 'end_turn' }; },
    close() {}, cancel() {},
  }) });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: req.headers['x-owner'] || 'owner' }; next(); });
  app.use(acp.router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await acp.shutdown(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  const call = async (url, method = 'GET', body, owner = 'owner') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}` + url, { method, headers: { 'Content-Type': 'application/json', 'x-owner': owner }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const created = await call('/sessions', 'POST', { agentId: 'agent', cwd: root });
  assert.equal(created.status, 201);
  const id = created.data.id; const url = '/sessions/' + id;
  assert.equal((await call(url + '/prompt', 'POST', { text: 'hello' })).status, 202);
  for (let attempt = 0; attempt < 100; attempt++) { if (!(await call(url)).data.busy) break; await new Promise(resolve => setTimeout(resolve, 5)); }
  const before = (await call(url)).data.events;
  assert.ok(before.some(event => event.kind === 'user'));
  assert.equal((await acp.listSessions('someone-else')).length, 0);
  assert.equal((await call(url + '/archive', 'POST')).status, 200);
  assert.equal((await call(url, 'PUT', { summary: 'My renamed chat' })).status, 200);
  await call(url + '/toggle-star', 'POST'); await call(url + '/hide', 'POST');
  assert.equal((await call(url)).data.hidden, true);
  await call(url + '/restore', 'POST');
  assert.deepEqual((await call(url)).data.events, before, 'metadata edits preserve the unloaded journal');
  assert.equal((await call(url + '/reconnect', 'POST', {}, 'someone-else')).status, 404);
  const resumed = await call(url + '/reconnect', 'POST');
  assert.equal(resumed.status, 201); assert.equal(resumed.data.id, id); assert.equal(loads, 1);
  assert.equal(resumed.data.title, 'My renamed chat'); assert.equal(resumed.data.isStarred, true);
  assert.deepEqual((await call(url)).data.events, before);
  assert.equal((await acp.listSessions('owner')).length, 1, 'reconnect does not create a duplicate entry');
  await call(url + '/archive', 'POST'); rejectLoad = true;
  assert.equal((await call(url + '/reconnect', 'POST')).status, 502);
  const failed = (await call(url)).data;
  assert.equal(failed.archived, true); assert.equal(failed.title, 'My renamed chat');
  assert.deepEqual(failed.events, before, 'a failed reconnect cannot delete or rewrite saved history');
});
