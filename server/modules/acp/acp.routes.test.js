import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import express from 'express';

import { createAcpRouter, parseAcpAgents } from './acp.routes.js';

test('operator configuration validates commands and unique ids', () => {
  assert.deepEqual(parseAcpAgents(''), []);
  const valid = { id: 'test', command: 'agent', args: ['acp'] };
  assert.equal(parseAcpAgents(JSON.stringify([valid]))[0].name, 'test');
  assert.throws(() => parseAcpAgents(JSON.stringify([valid, valid])), /Invalid ACP agent/);
  assert.throws(() => parseAcpAgents(JSON.stringify([{ ...valid, args: 'acp' }])), /Invalid ACP agent/);
});

test('interactive ACP API enforces configured agents, workspace, ownership and approvals', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gajae-acp-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'gajae-acp-outside-'));
  await mkdir(path.join(root, 'project'));
  await symlink(outside, path.join(root, 'escape'), 'junction');
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); });

  let launches = 0;
  let closed = false;
  const acp = createAcpRouter({
    root, agents: [{ id: 'mock', name: 'Mock', command: 'trusted-agent', args: ['acp'] }],
    createClient: (options) => {
      launches += 1;
      assert.equal(options.command, 'trusted-agent');
      assert.deepEqual(options.args, ['acp']);
      return {
        initialize: async () => ({ protocolVersion: 1 }),
        newSession: async () => ({ sessionId: 'remote' }),
        prompt: async (id, text) => {
          assert.equal(id, 'remote');
          assert.equal(text, 'hello');
          options.onUpdate({ sessionId: id, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } } });
          const option = await options.onPermission({ sessionId: id, toolCall: { title: 'Test' }, options: [{ optionId: 'allow', name: 'Allow' }] });
          return { stopReason: option === 'allow' ? 'end_turn' : 'cancelled' };
        },
        cancel: () => {},
        close: () => { closed = true; },
      };
    },
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: req.headers['x-test-user'] || 'owner' }; next(); });
  app.use(acp.router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { acp.shutdown(); server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (route, method = 'GET', body, user = 'owner') => {
    const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'x-test-user': user }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };

  assert.equal((await call('/agents')).data.agents[0].command, undefined);
  assert.equal((await call('/sessions', 'POST', { agentId: 'unknown', cwd: root })).status, 400);
  assert.equal((await call('/sessions', 'POST', { agentId: 'mock', cwd: path.join(root, 'escape') })).status, 400);
  assert.equal(launches, 0);
  const created = await call('/sessions', 'POST', { agentId: 'mock', cwd: path.join(root, 'project'), command: 'untrusted' });
  assert.equal(created.status, 201);
  assert.equal(launches, 1);
  const url = '/sessions/' + created.data.id;
  assert.equal((await call(url, 'GET', undefined, 'other')).status, 404);
  assert.equal((await call(url + '/prompt', 'POST', { text: 'hello' })).status, 202);
  assert.equal((await call(url + '/prompt', 'POST', { text: 'hello' })).status, 409);
  const busy = (await call(url)).data;
  assert.equal(busy.busy, true);
  assert.equal(busy.permissions.length, 1);
  assert.equal(busy.events.some((event) => event.kind === 'update'), true);
  const permissionId = busy.permissions[0].id;
  assert.equal((await call(url + '/permission', 'POST', { id: permissionId, optionId: 'invented' })).status, 400);
  assert.equal((await call(url + '/permission', 'POST', { id: permissionId, optionId: 'allow' })).status, 200);
  const finished = (await call(url)).data;
  assert.equal(finished.busy, false);
  assert.equal(finished.events.at(-1).payload.stopReason, 'end_turn');
  assert.equal((await call(url, 'DELETE')).status, 200);
  assert.equal(closed, true);
});
