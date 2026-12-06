import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import express from 'express';

import { createAcpHistory } from './acp-history.js';
import { createAcpRouter, parseAcpAgents } from './acp.routes.js';

test('operator configuration validates commands and unique ids', () => {
  assert.deepEqual(parseAcpAgents(''), []);
  const valid = { id: 'test', command: 'agent', args: ['acp'] };
  assert.equal(parseAcpAgents(JSON.stringify([valid]))[0].name, 'test');
  assert.throws(() => parseAcpAgents(JSON.stringify([valid, valid])), /Invalid ACP agent/);
  assert.throws(() => parseAcpAgents(JSON.stringify([{ ...valid, args: 'acp' }])), /Invalid ACP agent/);
});

test('interactive ACP API enforces configured agents, workspace, ownership and approvals', { timeout: 30_000 }, async (t) => {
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
  t.after(async () => { await acp.shutdown(); server.close(); server.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (route, method = 'GET', body, user = 'owner') => {
    const response = await fetch(base + route, { signal: AbortSignal.timeout(5000), method, headers: { 'content-type': 'application/json', 'x-test-user': user }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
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


test('web settings persist and interactive login reconnects the same agent without persisting terminal output', { timeout: 30_000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gajae-acp-settings-'));
  const history = createAcpHistory(path.join(root, 'history'));
  let launches = 0;
  let finishLogin;
  const loginCompleted = new Promise((resolve) => { finishLogin = resolve; });
  let entered;
  const acp = createAcpRouter({
    root, history, settingsManaged: true,
    createClient: (options) => {
      launches++;
      assert.equal(options.terminalAuth, true);
      return {
        initialize: async () => ({ protocolVersion: 1, authMethods: [{ id: 'login', name: 'Login', type: 'terminal', args: ['--login'], env: { ACP_INTERACTIVE_LOGIN: '1' } }] }),
        newSession: async () => ({ sessionId: 'logged-in', availableCommands: [{ name: 'skill:ralplan' }] }),
        prompt: async (_id, text) => {
          assert.equal(text, '/skill:ralplan plan a fix');
          return { stopReason: 'end_turn' };
        },
        close: () => {},
      };
    },
    terminalLogin: async (agent, method) => {
      assert.equal(agent.command, 'trusted-agent');
      assert.deepEqual(method.args, ['--login']);
      return {
        completed: loginCompleted,
        read: () => ({ output: 'private login code', done: false }),
        write: (text) => { entered = text; finishLogin(0); },
        stop: () => finishLogin(null),
      };
    },
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: req.headers['x-test-user'] || 'owner' }; next(); });
  app.use(acp.router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => { await acp.shutdown(); server.close(); server.closeAllConnections(); await rm(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function call(route, method = 'GET', body, user = 'owner') {
    const response = await fetch(base + route, { signal: AbortSignal.timeout(5000), method, headers: { 'content-type': 'application/json', 'x-test-user': user }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }
  assert.deepEqual((await call('/settings')).data, { enabled: false, supported: true });
  assert.equal((await call('/settings', 'PUT', { enabled: true })).status, 400);
  assert.equal((await call('/settings', 'PUT', { enabled: true, confirmed: true })).status, 200);
  assert.equal(createAcpHistory(path.join(root, 'history')).readSettings().enabled, true);
  assert.equal((await call('/agents/custom', 'POST', { confirmed: true, agent: { id: 'mock', command: 'trusted-agent', args: ['acp'] } })).status, 200);
  const created = await call('/sessions', 'POST', { agentId: 'mock', cwd: root });
  assert.equal(created.status, 201);
  assert.equal(created.data.info.authMethods[0].env, undefined);
  const url = '/sessions/' + created.data.id;
  assert.equal((await call(url + '/start', 'POST', { methodId: 'login' })).status, 400);
  assert.equal((await call(url + '/start', 'POST', { methodId: 'login', confirmed: true })).status, 202);
  assert.equal((await call(url, 'GET', undefined, 'other')).status, 404);
  assert.equal((await call(url)).data.login.output, 'private login code');
  assert.equal((await call('/sessions')).data.sessions[0].login, null);
  assert.equal((await call(url + '/login/input', 'POST', { text: 'code\r' })).status, 200);
  assert.equal(entered, 'code\r');
  const ready = (await call(url)).data;
  assert.equal(ready.remoteId, 'logged-in');
  assert.equal(ready.login, null);
  assert.equal(launches, 2);
  assert.equal((await call(url + '/prompt', 'POST', { text: 'plan a fix', workflow: 'ralplan' })).status, 202);
  const finished = (await call(url)).data;
  assert.equal(finished.events.at(-1).payload.stopReason, 'end_turn');
  assert.equal(JSON.stringify(await history.list()).includes('private login code'), false);
  assert.equal((await call('/settings', 'PUT', { enabled: false })).status, 409);
  assert.equal((await call(url + '/archive', 'POST')).status, 200);
  assert.equal((await call('/settings', 'PUT', { enabled: false })).status, 200);
  assert.equal((await call('/agents')).data.agents.length, 0);
});

test('ACP approvals honor workspace policy and explicit always-allow without inventing agent options', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'acp-policy-'));
  let policy = { mode: 'ask', allowAlways: [] }; let requestKind = 'execute'; let offerOnce = true;
  const choices = [];
  const acp = createAcpRouter({ root, agents: [{ id: 'mock', command: 'agent', args: [] }],
    resolvePermissions: () => policy,
    grantAlwaysAllow: (_cwd, tool) => { policy.allowAlways.push(tool); },
    createClient: options => ({ initialize: async () => ({ protocolVersion: 1 }), newSession: async () => ({ sessionId: 'remote' }), close() {}, cancel() {},
      prompt: async () => { const option = await options.onPermission({ sessionId: 'remote', toolCall: { kind: requestKind, title: 'test command' }, options: [{ optionId: offerOnce ? 'yes-once' : 'yes-always', kind: offerOnce ? 'allow_once' : 'allow_always', name: 'Allow' }, { optionId: 'no', kind: 'reject_once', name: 'Deny' }] }); choices.push(option); return { stopReason: 'end_turn' }; },
    }),
  });
  const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.user = { id: 'owner' }; next(); }); app.use(acp.router);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await acp.shutdown(); server.closeAllConnections(); server.close(); await rm(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (url, body) => { const response = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return response.json(); };
  const session = await call('/sessions', { agentId: 'mock', cwd: root }); const route = '/sessions/' + session.id;
  await call(route + '/prompt', { text: 'test' });
  let view = await call(route); assert.equal(view.permissions.length, 1);
  await call(route + '/permission', { id: view.permissions[0].id, optionId: 'yes-once', always: true });
  assert.deepEqual(policy.allowAlways, ['bash']); assert.deepEqual(choices, ['yes-once']);
  await call(route + '/prompt', { text: 'test' }); assert.deepEqual(choices, ['yes-once', 'yes-once']);
  policy = { mode: 'auto_edits', allowAlways: [] }; requestKind = 'edit';
  await call(route + '/prompt', { text: 'test' }); assert.equal(choices.length, 3);
  requestKind = 'execute'; await call(route + '/prompt', { text: 'test' });
  view = await call(route); assert.equal(view.permissions.length, 1);
  policy = { mode: 'bypass', allowAlways: [] };
  await call(route + '/apply-permissions', {}); view = await call(route);
  assert.equal(view.permissions.length, 0); assert.equal(choices.at(-1), 'yes-once');
  offerOnce = false;
  await call(route + '/prompt', { text: 'test' }); view = await call(route);
  assert.equal(view.permissions.length, 1, 'bypass cannot silently persist an agent-global grant');
  await call(route + '/permission', { id: view.permissions[0].id, optionId: null });
  assert.equal(choices.at(-1), undefined);
});

test('native ACP settings and discovery work without enabling standalone agents', async (t) => {
  let state = { supported: true, cliPath: 'agy', mode: 'bridge', permissionMode: 'deny', requiresRestart: false };
  let tests = 0;
  const acp = createAcpRouter({ settingsManaged: true, nativeAntigravity: {
    read: () => state,
    save: (body) => { state = { ...state, cliPath: body.cliPath, requiresRestart: true }; return state; },
    test: async () => { tests++; return { models: ['agy/gemini-4-neon'] }; },
  } });
  const app = express(); app.use(express.json()); app.use(acp.router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await acp.shutdown(); server.close(); server.closeAllConnections(); });
  const call = (url, method = 'GET', body) => fetch('http://127.0.0.1:' + server.address().port + url, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal((await (await call('/settings')).json()).supported, false);
  assert.equal((await (await call('/native-antigravity')).json()).cliPath, 'agy');
  assert.deepEqual(await (await call('/native-antigravity/test', 'POST')).json(), { models: ['agy/gemini-4-neon'] });
  assert.equal((await call('/native-antigravity', 'PUT', { cliPath: '/data/bin/agy' })).status, 400);
  assert.equal((await call('/native-antigravity', 'PUT', { cliPath: '/data/bin/agy', confirmed: true })).status, 200);
  assert.equal((await call('/native-antigravity/test', 'POST')).status, 409);
  assert.equal(tests, 1);
});
