import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WebSocket, WebSocketServer } from 'ws';

import { closeConnection, initializeDatabase, projectPermissionsDb, sessionsDb } from '@/modules/database/index.js';
import { createSession, mergeOidcConfig, revokeAllSessions, SESSION_COOKIE, writeOidcConfig } from '@/modules/oidc/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { createScheduledChatTurn, handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import { readUnsubmittedPrompt, saveRetryCommand } from '@/modules/websocket/services/retry-command.js';
import type { NormalizedMessage } from '@/shared/types.js';

type OutboundFrame = {
  readonly kind: string;
  readonly [key: string]: unknown;
};

function isOutboundFrame(value: unknown): value is OutboundFrame {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'kind' in value &&
    typeof value.kind === 'string'
  );
}

function parseOutboundFrame(raw: string): OutboundFrame {
  const parsed: unknown = JSON.parse(raw);
  if (!isOutboundFrame(parsed)) {
    throw new Error(`Expected an outbound websocket frame, received ${raw}`);
  }

  return parsed;
}
class FakeWebSocket extends EventEmitter {
  readyState = 1;
  sent: OutboundFrame[] = [];
  closes: Array<{ code: number; reason: string }> = [];

  send(value: string): void {
    this.sent.push(parseOutboundFrame(value));
  }
  close(code = 1000, reason = ''): void {
    this.closes.push({ code, reason });
    this.readyState = 3;
    this.emit('close');
  }
}

const flushMessages = () => new Promise<void>((resolve) => setImmediate(resolve));

function exchangeFrames(client: WebSocket, request: unknown, finished: (frame: OutboundFrame) => boolean): Promise<OutboundFrame[]> {
  return new Promise((resolve, reject) => {
    const frames: OutboundFrame[] = [];
    const cleanup = () => { clearTimeout(timer); client.off('message', receive); client.off('error', fail); };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const receive = (raw: unknown) => {
      try {
        const frame = parseOutboundFrame(String(raw));
        frames.push(frame);
        if (frame.kind === 'protocol_error') throw new Error(JSON.stringify(frame));
        if (finished(frame)) { cleanup(); resolve(frames); }
      } catch (error) { fail(error as Error); }
    };
    const timer = setTimeout(() => fail(new Error(`Timed out waiting for frames: ${JSON.stringify(frames)}`)), 3000);
    client.on('message', receive);
    client.on('error', fail);
    client.send(JSON.stringify(request));
  });
}

test('real websocket reconnect scopes replay to each chat.send run and survives a registry restart', { timeout: 15000 }, async () => {
  await withIsolatedDatabase(async () => {
    const sessionId = 'two-turn-replay';
    sessionsDb.createAppSession(sessionId, 'gjc', '/workspace/replay');
    let finishProvider: (() => void) | undefined;
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const clients: WebSocket[] = [];
    try {
      await once(server, 'listening');
      server.on('connection', (socket, request) => handleChatConnection(socket, request as never, {
        spawnFns: { gjc: (command, _options, rawWriter) => {
          const writer = rawWriter as { send(frame: Partial<NormalizedMessage>): void };
          if (command === 'first') {
            for (let index = 0; index < 7; index += 1) writer.send({ kind: 'stream_delta', content: `first-${index}` });
            writer.send({ kind: 'stream_end', content: 'First answer' });
            writer.send({ kind: 'complete', exitCode: 0 });
            return Promise.resolve();
          }
          writer.send({ kind: 'stream_delta', content: 'Second ' });
          writer.send({ kind: 'thinking', content: 'Second reasoning' });
          writer.send({ kind: 'stream_end', content: 'Second answer' });
          writer.send({ kind: 'status', text: 'ready' });
          return new Promise<void>((resolve) => { finishProvider = resolve; });
        } },
        abortFns: { gjc: async () => false }, resolveToolApproval() {}, getPendingApprovalsForSession: () => [],
        resolveSessionModel: async () => undefined,
      }));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const connect = async () => {
        const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
        clients.push(client);
        await once(client, 'open');
        return client;
      };
      const sender = await connect();
      const first = await exchangeFrames(sender, { type: 'chat.send', sessionId, content: 'first' }, frame => frame.kind === 'complete');
      const firstGeneration = first[0].replayGeneration;
      assert.equal(typeof firstGeneration, 'string');
      assert.ok(first.every(frame => frame.replayGeneration === firstGeneration));
      assert.deepEqual(first.map(frame => frame.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const second = await exchangeFrames(sender, { type: 'chat.send', sessionId, content: 'second' }, frame => frame.kind === 'status');
      const secondGeneration = second[0].replayGeneration;
      assert.notEqual(secondGeneration, firstGeneration);
      assert.ok(second.every(frame => frame.replayGeneration === secondGeneration));
      assert.deepEqual(second.map(frame => frame.seq), [1, 2, 3, 4]);
      sender.close();
      await once(sender, 'close');

      const subscribe = async (cursor: Record<string, unknown>) => {
        const client = await connect();
        // A following empty-session subscription is an ordered wire barrier:
        // assert the entire replay, including the zero-frame cursor case.
        const frames = await exchangeFrames(client, {
          type: 'chat.subscribe', sessions: [{ sessionId, ...cursor }, { sessionId: 'replay-barrier' }],
        }, frame => frame.sessionId === 'replay-barrier');
        client.close();
        await once(client, 'close');
        assert.equal(frames.at(-1)?.replayGeneration, null);
        return frames.slice(0, -1);
      };
      for (const lastSeq of [1, 4, 9]) {
        const frames = await subscribe({ replayGeneration: firstGeneration, lastSeq });
        assert.equal(frames[0].kind, 'chat_subscribed');
        assert.equal(frames[0].replayGeneration, secondGeneration);
        assert.equal(frames[0].lastSeq, 4);
        assert.equal(frames[0].isProcessing, true);
        assert.deepEqual(frames.slice(1), second, `old cursor ${lastSeq} must replay the whole new run`);
      }
      for (const cursor of [{ lastSeq: 2 }, { replayGeneration: null, lastSeq: 9 },
        { replayGeneration: secondGeneration, lastSeq: 999 }, { replayGeneration: secondGeneration, lastSeq: 1.5 }]) {
        assert.deepEqual((await subscribe(cursor)).slice(1), second, 'missing or invalid cursors replay from zero');
      }
      assert.deepEqual((await subscribe({ replayGeneration: secondGeneration, lastSeq: 2 })).slice(1), second.slice(2));
      assert.deepEqual((await subscribe({ replayGeneration: secondGeneration, lastSeq: 4 })).slice(1), []);

      // Clearing the registry reproduces a fresh process with no remembered
      // generation; a new run of the same app session must still be valid.
      chatRunRegistry.clearAll();
      finishProvider?.();
      await flushMessages();
      const restartedSender = await connect();
      const restarted = await exchangeFrames(restartedSender, { type: 'chat.send', sessionId, content: 'after-restart' }, frame => frame.kind === 'status');
      assert.notEqual(restarted[0].replayGeneration, secondGeneration);
      assert.deepEqual((await subscribe({ replayGeneration: secondGeneration, lastSeq: 4 })).slice(1), restarted);
    } finally {
      finishProvider?.();
      for (const client of clients) client.terminate();
      for (const client of server.clients) client.terminate();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});

test('chat.subscribe replays a completed run for a reconnecting cursor', async () => {
  const originalSocket = new FakeWebSocket();
  const reconnectingSocket = new FakeWebSocket();
  const freshSocket = new FakeWebSocket();
  const sessionId = 'completed-run-replay';

  try {
    const run = chatRunRegistry.startRun({
      appSessionId: sessionId,
      provider: 'gjc',
      providerSessionId: null,
      connection: originalSocket as unknown as WebSocket,
      userId: 'user-1',
    });
    assert.ok(run);
    run.writer.send({ kind: 'stream_delta', content: 'Finished answer' });
    run.writer.send({ kind: 'complete', exitCode: 0 });

    const dependencies = {
      spawnFns: {} as never,
      abortFns: {} as never,
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
    };
    const subscribe = async (socket: FakeWebSocket, lastSeq: number) => {
      handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, dependencies);
      socket.emit('message', JSON.stringify({
        type: 'chat.subscribe',
        sessions: [{ sessionId, replayGeneration: run.replayGeneration, lastSeq }],
      }));
      await flushMessages();
      return socket.sent.filter((frame) => frame.sessionId === sessionId).map((frame) => frame.kind);
    };

    assert.deepEqual(await subscribe(reconnectingSocket, 1), ['chat_subscribed', 'complete']);
    assert.equal(reconnectingSocket.sent.find((frame) => frame.kind === 'chat_subscribed')?.isProcessing, false);
    // A fresh page has no cursor and reads the transcript instead of replaying it.
    assert.deepEqual(await subscribe(freshSocket, 0), ['chat_subscribed']);
  } finally {
    originalSocket.emit('close');
    reconnectingSocket.emit('close');
    freshSocket.emit('close');
    chatRunRegistry.clearAll();
    connectedClients.clear();
  }
});

test('chat.subscribe recovers GJC approvals from the app session scope', async () => {
  const originalConnection = new FakeWebSocket();
  const reconnectingSocket = new FakeWebSocket();
  const requestedScopes: string[] = [];

  try {
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-gjc-approval',
      provider: 'gjc',
      providerSessionId: 'provider-native-id',
      connection: originalConnection as unknown as WebSocket,
      userId: 'user-1',
    });
    assert.ok(run);

    handleChatConnection(
      reconnectingSocket as unknown as WebSocket,
      { user: { id: 'user-1' } } as never,
      {
        spawnFns: {} as never,
        abortFns: {} as never,
        resolveToolApproval() {},
        getPendingApprovalsForSession: (scope) => {
          requestedScopes.push(scope);
          return [{ requestId: 'approval-1', sessionId: scope, toolName: 'browser' }];
        },
      },
    );

    reconnectingSocket.emit('message', JSON.stringify({
      type: 'chat.subscribe',
      sessions: [{ sessionId: 'app-gjc-approval' }],
    }));
    await flushMessages();

    assert.deepEqual(requestedScopes, ['app-gjc-approval']);
    const subscribed = reconnectingSocket.sent.find((frame) => frame.kind === 'chat_subscribed');
    assert.ok(subscribed);
    assert.deepEqual(subscribed.pendingPermissions, [{
      requestId: 'approval-1',
      sessionId: 'app-gjc-approval',
      toolName: 'browser',
    }]);
  } finally {
    reconnectingSocket.emit('close');
    chatRunRegistry.clearAll();
    connectedClients.clear();
  }
});


async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'chat-websocket-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('an already-open OIDC chat socket cannot act after its desktop session is revoked', async () => {
  await withIsolatedDatabase(async () => {
    writeOidcConfig(mergeOidcConfig({
      enabled: true, issuer: 'https://id.example.test', clientId: 'desktop',
      clientSecret: 'test-secret', allowLocal: false,
    }));
    const login = createSession({ sub: 'desktop-owner', email: 'owner@example.test', desktopDeviceId: 'fixture-desktop' });
    const socket = new FakeWebSocket();
    const request = {
      user: { id: 'owner' },
      headers: { cookie: `${SESSION_COOKIE}=${login.token}` },
      socket: { remoteAddress: '203.0.113.15' },
      url: '/ws',
    };
    handleChatConnection(socket as unknown as WebSocket, request as never, {
      spawnFns: {} as never,
      abortFns: {} as never,
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
    });
    socket.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: 'owned-session' }] }));
    await flushMessages();
    assert.equal(socket.closes.length, 0, 'signed-in socket is admitted');
    revokeAllSessions();
    const before = socket.sent.length;
    socket.emit('message', JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: 'owned-session' }] }));
    await flushMessages();
    assert.deepEqual(socket.closes, [{ code: 1008, reason: 'sign-in-required' }]);
    assert.equal(socket.sent.length, before, 'revoked session receives no subscription or command response');
  });
});

test('chat.send carries the project\'s stored permission policy and ignores what the browser sends', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('policy-session', 'gjc', '/workspace/policy-project');
    projectPermissionsDb.setMode('/workspace/policy-project', 'ask');
    projectPermissionsDb.addAllowAlways('/workspace/policy-project', 'bash');
    const socket = new FakeWebSocket();
    let receivedOptions: Record<string, unknown> | undefined;

    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, {
      spawnFns: {
        gjc: (_command, options, writer) => {
          receivedOptions = options;
          (writer as { sendComplete(options: { exitCode: number }): void }).sendComplete({ exitCode: 0 });
          return Promise.resolve();
        },
      },
      abortFns: { gjc: async () => false },
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      resolveSessionModel: async () => undefined,
    });

    socket.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: 'policy-session',
      content: 'run it',
      // A browser cannot widen the policy from the request.
      options: { model: 'default', skipPermissions: true, permissions: { mode: 'bypass', allowAlways: ['eval'] } },
    }));
    await flushMessages();
    await flushMessages();

    assert.deepEqual(receivedOptions?.permissions, { mode: 'ask', allowAlways: ['bash'] });
    assert.equal('skipPermissions' in (receivedOptions ?? {}), false);
    socket.emit('close');
  });
});

test('chat.send forwards only the browser\'s own UI options, never session or tool policy', async () => {
  // Permission mode was already server-owned; sessionRoot, toolNames, spawns,
  // bashPolicy and credential are the rest of the same contract. A browser that
  // can move the session root or widen the tool set makes the policy meaningless.
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('contract-session', 'gjc', '/workspace/contract-project');
    const socket = new FakeWebSocket();
    let receivedOptions: Record<string, unknown> | undefined;

    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, {
      spawnFns: {
        gjc: (_command, options, writer) => {
          receivedOptions = options;
          (writer as { sendComplete(options: { exitCode: number }): void }).sendComplete({ exitCode: 0 });
          return Promise.resolve();
        },
      },
      abortFns: { gjc: async () => false },
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      resolveSessionModel: async () => 'pinned-model',
    });

    socket.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: 'contract-session',
      content: 'run it',
      options: {
        effort: 'high', sessionSummary: 'A label', retryLastTurn: true,
        sessionRoot: '/etc', cwd: '/etc', projectPath: '/etc',
        toolNames: ['bash', 'computer'], spawns: '*', bashPolicy: { allowedPrefixes: ['sudo'] },
        credential: { kind: 'inline', value: 'secret' }, browserBackend: 'builtin',
      },
    }));
    await flushMessages();
    await flushMessages();

    assert.equal(receivedOptions?.effort, 'high');
    assert.equal(receivedOptions?.sessionSummary, 'A label');
    // A retry is a UI intent, not policy: it rides through while the runtime
    // knobs below stay server-owned.
    assert.equal(receivedOptions?.retryLastTurn, true);
    assert.equal(receivedOptions?.model, 'pinned-model');
    assert.equal(receivedOptions?.cwd, '/workspace/contract-project');
    assert.equal(receivedOptions?.projectPath, '/workspace/contract-project');
    for (const name of ['sessionRoot', 'toolNames', 'spawns', 'bashPolicy', 'credential', 'browserBackend']) {
      assert.equal(name in (receivedOptions ?? {}), false, `${name} must not come from the browser`);
    }
    socket.emit('close');
  });
});

test('chat.send forwards a side-chat handoff to the worker without a prose prompt', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('btw-handoff-session', 'gjc', '/workspace/btw-project');
    const socket = new FakeWebSocket();
    let receivedCommand: string | undefined;
    let receivedOptions: Record<string, unknown> | undefined;
    const exchanges = [
      { question: 'Should we use a queue?', answer: 'A queue keeps the turn sequential.' },
      { question: 'What about retries?', answer: 'Retry only after the current turn settles.' },
    ];

    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, {
      spawnFns: {
        gjc: (command, options, writer) => {
          receivedCommand = command;
          receivedOptions = options;
          (writer as { sendComplete(options: { exitCode: number }): void }).sendComplete({ exitCode: 0 });
          return Promise.resolve();
        },
      },
      abortFns: { gjc: async () => false },
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      resolveSessionModel: async () => 'pinned-model',
    });

    socket.emit('message', JSON.stringify({
      type: 'chat.send',
      sessionId: 'btw-handoff-session',
      content: '',
      options: { btwHandoff: exchanges },
    }));
    await flushMessages();
    await flushMessages();

    assert.equal(receivedCommand, '', 'the handoff is a custom message, not a prose prompt');
    assert.deepEqual(receivedOptions?.btwHandoff, exchanges);
    socket.emit('close');
  });
});

test('chat.send refuses the turn when the session model cannot be resolved', async () => {
  // A resume session's model is pinned. Falling back to the browser's model on
  // a storage failure would let a client repin a session it is only resuming.
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('pin-session', 'gjc', '/workspace/pin-project');
    const socket = new FakeWebSocket();
    let spawns = 0;

    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, {
      spawnFns: { gjc: () => { spawns += 1; return Promise.resolve(); } },
      abortFns: { gjc: async () => false },
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      resolveSessionModel: async () => { throw new Error('model store unavailable'); },
    });

    socket.emit('message', JSON.stringify({
      type: 'chat.send', sessionId: 'pin-session', content: 'run it', options: { model: 'attacker-model' },
    }));
    await flushMessages();
    await flushMessages();

    assert.equal(spawns, 0, 'no run starts on an unresolved model');
    const failure = socket.sent.find((frame) => frame.kind === 'error');
    assert.equal(failure?.code, 'MODEL_UNAVAILABLE');
    // The run keeps it, so a viewer that was disconnected still learns of it.
    assert.deepEqual(chatRunRegistry.replayEvents('pin-session', 0).map((event) => event.kind), ['error', 'complete']);
    assert.equal(chatRunRegistry.isProcessing('pin-session'), false, 'the run registry is released');
    socket.emit('close');
  });
});

test('a failed always-allow persist downgrades the answer to one shot and says so', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('persist-session', 'gjc', '/workspace/persist-project');
    const socket = new FakeWebSocket();
    const decisions: Array<{ requestId: string; decision: Record<string, unknown> }> = [];

    const run = chatRunRegistry.startRun({
      appSessionId: 'persist-session', provider: 'gjc', providerSessionId: null,
      connection: socket as unknown as WebSocket, userId: 'user-1',
    });
    assert.ok(run);
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, {
      spawnFns: {} as never,
      abortFns: {} as never,
      resolveToolApproval: (requestId, decision) => { decisions.push({ requestId, decision }); },
      getPendingApprovalsForSession: () => [],
      grantAlwaysAllow: () => { throw new Error('project policy store unavailable'); },
    });

    run.writer.send({ kind: 'permission_request', provider: 'gjc', sessionId: 'persist-session', requestId: 'perm-1', toolName: 'bash', input: { command: 'ls' } });
    socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId: 'perm-1', allow: true, always: true }));
    await flushMessages();

    assert.deepEqual(decisions.map(({ decision }) => decision.allow), [true], 'this turn is still answered');
    assert.equal('always' in decisions[0]!.decision, false, 'the worker is not told to stop asking');
    const notice = socket.sent.find((frame) => frame.kind === 'permission_always_failed');
    assert.equal(notice?.requestId, 'perm-1');
    assert.equal(notice?.toolName, 'bash');
    socket.emit('close');
  });
});

test('chat.permission-response with always remembers the provider\'s tool for the project', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('always-session', 'gjc', '/workspace/always-project');
    const socket = new FakeWebSocket();
    const decisions: Array<{ requestId: string; decision: Record<string, unknown> }> = [];

    const run = chatRunRegistry.startRun({
      appSessionId: 'always-session', provider: 'gjc', providerSessionId: null,
      connection: socket as unknown as WebSocket, userId: 'user-1',
    });
    assert.ok(run);
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, {
      spawnFns: {} as never,
      abortFns: {} as never,
      resolveToolApproval: (requestId, decision) => { decisions.push({ requestId, decision }); },
      getPendingApprovalsForSession: () => [],
    });

    // A second tab on the same session sees the cards too and must see them close.
    const viewer = new FakeWebSocket();
    chatRunRegistry.attachConnection('always-session', viewer as unknown as WebSocket);

    run.writer.send({ kind: 'permission_request', provider: 'gjc', sessionId: 'always-session', requestId: 'perm-1', toolName: 'bash', input: { command: 'ls' } });
    run.writer.send({ kind: 'permission_request', provider: 'gjc', sessionId: 'always-session', requestId: 'perm-2', toolName: 'eval', input: {} });
    assert.equal(chatRunRegistry.listRunningRuns()[0]?.awaitingInput, true);

    // The browser's own tool name is not trusted; the server uses the one it recorded.
    socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId: 'perm-1', allow: true, always: true, toolName: 'rm' }));
    // "Always" with a denial stores nothing, but it is forwarded: the runtime
    // answers reject_always and stops asking for the rest of the run.
    socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId: 'perm-2', allow: false, always: true }));
    await flushMessages();

    assert.deepEqual(projectPermissionsDb.get('/workspace/always-project').allow_always, ['bash']);
    assert.deepEqual(decisions.map(({ requestId, decision }) => [requestId, decision.allow, decision.always]), [
      ['perm-1', true, true],
      ['perm-2', false, true],
    ]);
    assert.equal(chatRunRegistry.listRunningRuns()[0]?.awaitingInput, false);
    const closedFor = (frames: OutboundFrame[]) => frames.filter((frame) => frame.kind === 'permission_cancelled').map((frame) => frame.requestId);
    assert.deepEqual(closedFor(viewer.sent), ['perm-1', 'perm-2']);
    assert.deepEqual(closedFor(socket.sent), ['perm-1', 'perm-2']);
    socket.emit('close');
  });
});

test('non-boolean approval values cannot grant or persist tool permissions', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('typed-permissions', 'gjc', '/workspace/typed-permissions');
    const socket = new FakeWebSocket();
    const decisions: boolean[] = [];
    const run = chatRunRegistry.startRun({
      appSessionId: 'typed-permissions', provider: 'gjc', providerSessionId: null,
      connection: socket as unknown as WebSocket, userId: 'user-1',
    });
    assert.ok(run);
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, {
      spawnFns: {} as never, abortFns: {} as never,
      resolveToolApproval: (_id, decision) => { decisions.push(decision.allow); },
      getPendingApprovalsForSession: () => [],
    });
    try {
      for (const [index, allow] of ['false', 'true', 1, [], {}, null].entries()) {
        const requestId = `typed-${index}`;
        run.writer.send({ kind: 'permission_request', requestId, toolName: 'bash' });
        socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId, allow, always: true }));
      }
      await flushMessages();
      assert.deepEqual(decisions, [false, false, false, false, false, false]);
      assert.deepEqual(projectPermissionsDb.get('/workspace/typed-permissions').allow_always, []);
    } finally {
      socket.emit('close');
    }
  });
});

test('chat.send prefers the session\'s persisted model choice over the client\'s global default', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('model-override-session', 'gjc', '/workspace/model-project');
    let receivedOptions: Record<string, unknown> | undefined;
    let resolverArgs: unknown[] = [];

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    try {
      await once(server, 'listening');
      server.on('connection', (socket, request) => {
        handleChatConnection(
          socket,
          Object.assign(request, { user: { id: 'test-user' } }),
          {
            spawnFns: {
              gjc: (_command, options, writer) => {
                receivedOptions = options;
                (writer as { sendComplete(options: { exitCode: number }): void }).sendComplete({ exitCode: 0 });
                return Promise.resolve();
              },
            },
            abortFns: { gjc: async () => false },
            resolveToolApproval() {},
            getPendingApprovalsForSession: () => [],
            resolveSessionModel: async (...args: unknown[]) => {
              resolverArgs = args;
              return 'anthropic/claude-opus-5';
            },
          },
        );
      });

      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected the websocket test server to bind a TCP port.');
      }

      const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
      try {
        await once(client, 'open');
        const completed = new Promise<void>((resolve, reject) => {
          client.on('message', (raw) => {
            try {
              if (parseOutboundFrame(String(raw)).kind === 'complete') resolve();
            } catch (error) {
              reject(error);
            }
          });
        });

        client.send(JSON.stringify({
          type: 'chat.send',
          sessionId: 'model-override-session',
          content: 'use my session model',
          options: { model: 'default' },
        }));
        await completed;

        // A session with no provider id yet is on its first turn, and the resolver is told so.
        assert.deepEqual(resolverArgs, ['gjc', 'model-override-session', 'default', { firstTurn: true }]);
        assert.equal(receivedOptions?.model, 'anthropic/claude-opus-5');
      } finally {
        client.terminate();
      }
    } finally {
      for (const client of server.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});

test('chat.send dispatches a non-Git GJC session directly in its persisted project directory', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('non-git-session', 'gjc', '/workspace/non-git-project');
    let receivedCommand = '';
    let receivedOptions: Record<string, unknown> | undefined;

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    try {
      await once(server, 'listening');
      server.on('connection', (socket, request) => {
        handleChatConnection(
          socket,
          Object.assign(request, { user: { id: 'test-user' } }),
          {
            spawnFns: {
              gjc: (command, options, writer) => {
                receivedCommand = command;
                receivedOptions = options;
                const chatWriter = writer as {
                  send(message: unknown): void;
                  sendComplete(options: { exitCode: number }): void;
                };
                chatWriter.send({
                  kind: 'assistant',
                  provider: 'gjc',
                  sessionId: 'direct-worker-session',
                  content: 'streamed directly',
                });
                chatWriter.sendComplete({ exitCode: 0 });
                return Promise.resolve();
              },
            },
            abortFns: { gjc: async () => false },
            resolveToolApproval() {},
            getPendingApprovalsForSession: () => [],
          },
        );
      });

      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected the websocket test server to bind a TCP port.');
      }

      const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
      try {
        await once(client, 'open');
        const frames: OutboundFrame[] = [];
        const completed = new Promise<void>((resolve, reject) => {
          client.on('message', (raw) => {
            try {
              const frame = parseOutboundFrame(String(raw));
              frames.push(frame);
              if (frame.kind === 'complete') {
                resolve();
              }
            } catch (error) {
              reject(error);
            }
          });
        });

        client.send(JSON.stringify({
          type: 'chat.send',
          sessionId: 'non-git-session',
          content: 'run directly',
          options: {
            cwd: '/client-controlled-directory',
            projectPath: '/client-controlled-project',
          },
        }));
        await completed;

        assert.equal(receivedCommand, 'run directly');
        assert.equal(receivedOptions?.cwd, '/workspace/non-git-project');
        assert.equal(receivedOptions?.projectPath, '/workspace/non-git-project');
        assert.deepEqual(
          frames.map((frame) => frame.kind),
          ['assistant', 'complete'],
        );
        assert.equal(frames[0]?.content, 'streamed directly');
        assert.equal(frames[0]?.sessionId, 'non-git-session');
        assert.equal(frames[1]?.success, true);
      } finally {
        client.terminate();
      }
    } finally {
      for (const client of server.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});

test('a runtime that reported its own failure does not get a second error bubble', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('failing-session', 'gjc', '/workspace/failing-project');

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    try {
      await once(server, 'listening');
      server.on('connection', (socket, request) => {
        handleChatConnection(
          socket,
          Object.assign(request, { user: { id: 'test-user' } }),
          {
            spawnFns: {
              // This is what the GJC supervisor does on a failed run: forward
              // the error and the terminal complete, then reject the promise.
              gjc: (_command, _options, writer) => {
                const chatWriter = writer as {
                  send(message: unknown): void;
                  sendComplete(options: { exitCode: number }): void;
                };
                chatWriter.send({
                  kind: 'error',
                  provider: 'gjc',
                  sessionId: 'failing-session',
                  content: 'GJC worker failed.',
                });
                chatWriter.sendComplete({ exitCode: 1 });
                return Promise.reject(new Error('GJC worker failed.'));
              },
            },
            abortFns: { gjc: async () => false },
            resolveToolApproval() {},
            getPendingApprovalsForSession: () => [],
          },
        );
      });

      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected the websocket test server to bind a TCP port.');
      }

      const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
      try {
        await once(client, 'open');
        const frames: OutboundFrame[] = [];
        const completed = new Promise<void>((resolve, reject) => {
          client.on('message', (raw) => {
            try {
              const frame = parseOutboundFrame(String(raw));
              frames.push(frame);
              if (frame.kind === 'complete') {
                resolve();
              }
            } catch (error) {
              reject(error);
            }
          });
        });

        client.send(JSON.stringify({
          type: 'chat.send',
          sessionId: 'failing-session',
          content: 'fail please',
          options: {},
        }));
        await completed;
        // The rejection is handled after the terminal frame, so give the
        // catch branch a turn before asserting nothing else arrived.
        await flushMessages();
        await flushMessages();

        assert.deepEqual(frames.map((frame) => frame.kind), ['error', 'complete']);
        assert.equal(frames[0]?.content, 'GJC worker failed.');
      } finally {
        client.terminate();
      }
    } finally {
      for (const client of server.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});

test('chat.abort uses the direct GJC run handle before the app session id', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('abort-session', 'gjc', '/workspace/non-git-project');
    const abortHandles: string[] = [];
    let startRun: (() => void) | undefined;
    let resolveRun: (() => void) | undefined;
    const providerRun = new Promise<void>((resolve) => {
      resolveRun = resolve;
    }) as Promise<void> & { abortHandle: string };
    providerRun.abortHandle = 'run-transient-handle';

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    try {
      await once(server, 'listening');
      server.on('connection', (socket, request) => {
        handleChatConnection(
          socket,
          Object.assign(request, { user: { id: 'test-user' } }),
          {
            spawnFns: {
              gjc: () => {
                startRun?.();
                return providerRun;
              },
            },
            abortFns: {
              gjc: async (abortHandle) => {
                abortHandles.push(abortHandle);
                return true;
              },
            },
            resolveToolApproval() {},
            getPendingApprovalsForSession: () => [],
          },
        );
      });

      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected the websocket test server to bind a TCP port.');
      }

      const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
      try {
        await once(client, 'open');
        const spawned = new Promise<void>((resolve) => {
          startRun = resolve;
        });
        client.send(JSON.stringify({
          type: 'chat.send',
          sessionId: 'abort-session',
          content: 'start direct run',
        }));
        await spawned;

        const completed = new Promise<OutboundFrame>((resolve, reject) => {
          client.on('message', (raw) => {
            try {
              const frame = parseOutboundFrame(String(raw));
              if (frame.kind === 'complete') {
                resolve(frame);
              }
            } catch (error) {
              reject(error);
            }
          });
        });
        client.send(JSON.stringify({ type: 'chat.abort', sessionId: 'abort-session' }));
        const complete = await completed;

        assert.deepEqual(abortHandles, ['run-transient-handle']);
        assert.equal(complete.aborted, true);
      } finally {
        resolveRun?.();
        client.terminate();
      }
    } finally {
      for (const client of server.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});

test('gjc.job.resume is rejected as an unknown message type', async () => {
  await withIsolatedDatabase(async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    try {
      await once(server, 'listening');
      server.on('connection', (socket, request) => {
        handleChatConnection(
          socket,
          Object.assign(request, { user: { id: 'test-user' } }),
          {
            spawnFns: { gjc: async () => undefined },
            abortFns: { gjc: async () => false },
            resolveToolApproval() {},
            getPendingApprovalsForSession: () => [],
          },
        );
      });

      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected the websocket test server to bind a TCP port.');
      }

      const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
      try {
        await once(client, 'open');
        const protocolError = new Promise<OutboundFrame>((resolve, reject) => {
          client.on('message', (raw) => {
            try {
              const frame = parseOutboundFrame(String(raw));
              if (frame.kind === 'protocol_error') {
                resolve(frame);
              }
            } catch (error) {
              reject(error);
            }
          });
        });
        client.send(JSON.stringify({
          type: 'gjc.job.resume',
          sessionId: 'ignored',
          content: 'resume',
        }));
        const frame = await protocolError;

        assert.equal(frame.code, 'UNKNOWN_MESSAGE_TYPE');
      } finally {
        client.terminate();
      }
    } finally {
      for (const client of server.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
});
test('OAuth websocket requests and events use the global supervisor without exposing submitted values', async () => {
  const socket = new FakeWebSocket();
  const calls: Array<{ method: string; attemptId?: string; value?: string }> = [];
  let emitOAuth: ((event: { method: 'oauth.phase'; payload: Record<string, unknown> }) => void) | undefined;
  handleChatConnection(
    socket as unknown as WebSocket,
    { user: { id: 'oauth-user' } } as never,
    {
      spawnFns: {} as never,
      abortFns: {} as never,
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      oauthSupervisor: {
        oauthProviders: async () => ({
          ok: true,
          result: { providers: [{ id: 'openai', name: 'OpenAI', available: true, authenticated: false }] },
        }),
        oauthStatus: async () => ({ ok: true, result: { activeAttempt: null } }),
        oauthStart: async (providerId) => {
          calls.push({ method: 'start', value: providerId });
          return { ok: true, result: { attemptId: 'attempt-1', providerId, phase: 'starting' } };
        },
        oauthSubmit: async (attemptId, value) => {
          calls.push({ method: 'submit', attemptId, value });
          return { ok: true, result: { attemptId, providerId: 'openai', phase: 'persisting' } };
        },
        oauthCancel: async (attemptId) => {
          calls.push({ method: 'cancel', attemptId });
          return { ok: true, result: { attemptId, providerId: 'openai', phase: 'cancelled' } };
        },
        subscribeOAuth(listener) {
          emitOAuth = listener as typeof emitOAuth;
          return () => {
            emitOAuth = undefined;
          };
        },
      },
    },
  );

  socket.emit('message', JSON.stringify({ type: 'oauth.providers' }));
  socket.emit('message', JSON.stringify({ type: 'oauth.start', providerId: 'openai' }));
  await flushMessages();
  socket.emit('message', JSON.stringify({
    type: 'oauth.submit',
    attemptId: 'attempt-1',
    value: 'secret-callback-value',
  }));
  await flushMessages();

  emitOAuth?.({
    method: 'oauth.phase',
    payload: { attemptId: 'attempt-1', providerId: 'openai', phase: 'completed' },
  });

  assert.equal(socket.sent[0]?.kind, 'oauth.providers');
  assert.equal(socket.sent[1]?.kind, 'oauth.start');
  assert.equal(socket.sent[2]?.kind, 'oauth.submit');
  assert.equal(socket.sent[3]?.kind, 'oauth.phase');
  assert.deepEqual(calls, [
    { method: 'start', value: 'openai' },
    { method: 'submit', attemptId: 'attempt-1', value: 'secret-callback-value' },
  ]);
  assert.equal(JSON.stringify(socket.sent).includes('secret-callback-value'), false);

  socket.emit('close');
  assert.equal(emitOAuth, undefined);
});

test('OAuth start replays early provider phases that arrive before ownership is recorded', async () => {
  const socket = new FakeWebSocket();
  let emitOAuth: ((event: { method: 'oauth.phase'; payload: Record<string, unknown> }) => void) | undefined;
  handleChatConnection(socket as unknown as WebSocket, { user: { id: 'early-oauth-owner' } } as never, {
    spawnFns: {} as never,
    abortFns: {} as never,
    resolveToolApproval() {},
    getPendingApprovalsForSession: () => [],
    oauthSupervisor: {
      oauthProviders: async () => ({ ok: true, result: { providers: [] } }),
      oauthStatus: async () => ({ ok: true, result: {} }),
      oauthStart: async () => {
        emitOAuth?.({ method: 'oauth.phase', payload: { attemptId: 'early-attempt', providerId: 'openai', phase: 'awaiting_browser' } });
        emitOAuth?.({ method: 'oauth.phase', payload: { attemptId: 'unrelated-attempt', providerId: 'openai', phase: 'awaiting_input' } });
        emitOAuth?.({ method: 'oauth.phase', payload: { attemptId: 'early-attempt', providerId: 'openai', phase: 'awaiting_input', valueKind: 'manual_code' } });
        return { ok: true, result: { attemptId: 'early-attempt', providerId: 'openai', phase: 'starting' } };
      },
      oauthSubmit: async () => ({ ok: true }),
      oauthCancel: async () => ({ ok: true }),
      subscribeOAuth(listener) {
        emitOAuth = listener as typeof emitOAuth;
        return () => { emitOAuth = undefined; };
      },
    },
  });
  socket.emit('message', JSON.stringify({ type: 'oauth.start', providerId: 'openai' }));
  await flushMessages();
  assert.deepEqual(socket.sent.map((frame) => frame.kind), ['oauth.start', 'oauth.phase']);
  assert.deepEqual(socket.sent[1]?.payload, {
    attemptId: 'early-attempt', providerId: 'openai', phase: 'awaiting_input', valueKind: 'manual_code',
  });
  assert.equal(JSON.stringify(socket.sent).includes('unrelated-attempt'), false);
  socket.emit('close');
});

test('OAuth attempt control and phase events are isolated to the authenticated owner', async () => {
  const owner = new FakeWebSocket();
  const otherUser = new FakeWebSocket();
  let submitCalls = 0;
  const listeners = new Set<(event: { method: 'oauth.phase'; payload: Record<string, unknown> }) => void>();
  const oauthSupervisor = {
    oauthProviders: async () => ({ ok: true, result: { providers: [] } }),
    oauthStatus: async () => ({
      ok: true,
      result: {
        providers: [],
        attempt: { attemptId: 'owned-attempt', providerId: 'openai', phase: 'awaiting_input' },
      },
    }),
    oauthStart: async () => ({
      ok: true,
      result: { attemptId: 'owned-attempt', providerId: 'openai', phase: 'starting' },
    }),
    oauthSubmit: async () => {
      submitCalls += 1;
      return { ok: true };
    },
    oauthCancel: async () => ({ ok: true }),
    subscribeOAuth(listener: (event: { method: 'oauth.phase'; payload: Record<string, unknown> }) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const dependencies = {
    spawnFns: {} as never,
    abortFns: {} as never,
    resolveToolApproval() {},
    getPendingApprovalsForSession: () => [],
    oauthSupervisor,
  };

  handleChatConnection(owner as unknown as WebSocket, { user: { id: 'owner' } } as never, dependencies);
  handleChatConnection(otherUser as unknown as WebSocket, { user: { id: 'other' } } as never, dependencies);
  owner.emit('message', JSON.stringify({ type: 'oauth.start', providerId: 'openai' }));
  await flushMessages();

  otherUser.emit('message', JSON.stringify({
    type: 'oauth.submit',
    attemptId: 'owned-attempt',
    value: 'must-not-cross-owner-boundary',
  }));
  otherUser.emit('message', JSON.stringify({ type: 'oauth.status' }));
  await flushMessages();
  for (const listener of listeners) {
    listener({
      method: 'oauth.phase',
      payload: { attemptId: 'owned-attempt', providerId: 'openai', phase: 'completed' },
    });
  }

  assert.equal(submitCalls, 0);
  assert.equal((otherUser.sent[0]?.payload as Record<string, unknown>).error instanceof Object, true);
  assert.equal((((otherUser.sent[0]?.payload as Record<string, unknown>).error) as Record<string, unknown>).code, 'oauth_attempt_not_owner');
  assert.equal(((otherUser.sent[1]?.payload as Record<string, unknown>).result as Record<string, unknown>).attempt, undefined);
  assert.equal(otherUser.sent.some((frame) => frame.kind === 'oauth.phase'), false);
  assert.equal(owner.sent.some((frame) => frame.kind === 'oauth.phase'), true);
  assert.equal(JSON.stringify(otherUser.sent).includes('must-not-cross-owner-boundary'), false);

  owner.emit('close');
  otherUser.emit('close');
});

test('raw login commands are rejected before a provider run starts', async () => {
  const socket = new FakeWebSocket();
  let spawned = false;
  handleChatConnection(
    socket as unknown as WebSocket,
    { user: { id: 'oauth-user' } } as never,
    {
      spawnFns: {
        gjc: async () => {
          spawned = true;
        },
      } as never,
      abortFns: {} as never,
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      oauthSupervisor: {
        oauthProviders: async () => ({ ok: true }),
        oauthStatus: async () => ({ ok: true }),
        oauthStart: async () => ({ ok: true }),
        oauthSubmit: async () => ({ ok: true }),
        oauthCancel: async () => ({ ok: true }),
        subscribeOAuth: () => () => {},
      },
    },
  );

  socket.emit('message', JSON.stringify({
    type: 'chat.send',
    sessionId: 'missing-session-is-never-resolved',
    content: '/login openai',
  }));
  await flushMessages();

  assert.equal(spawned, false);
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0]?.kind, 'protocol_error');
  assert.equal(socket.sent[0]?.code, 'LOGIN_UI_REQUIRED');
});

test('a stopped handoff retries the handoff with the newly selected model after reconnect', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('handoff-retry', 'gjc', '/workspace/retry');
    const calls: Array<{ command: string; model: unknown; retry: unknown }> = [];
    let model = 'provider/first';
    const dependencies = {
      spawnFns: { gjc: (command: string, options: Record<string, unknown>, rawWriter: unknown) => {
        calls.push({ command, model: options.model, retry: options.retryLastTurn });
        const writer = rawWriter as { sendComplete(input: { exitCode: number; aborted?: boolean }): void };
        writer.sendComplete({ exitCode: 0, ...(calls.length === 1 ? { aborted: true } : {}) });
        return Promise.resolve();
      } },
      abortFns: { gjc: async () => false }, resolveToolApproval() {}, getPendingApprovalsForSession: () => [], resolveSessionModel: async () => model,
    };
    let socket = new FakeWebSocket();
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, dependencies);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: 'handoff-retry', content: '/handoff preserve my Firefox work', options: {} }));
    await flushMessages(); await flushMessages();
    chatRunRegistry.clearAll();
    model = 'provider/second';
    socket = new FakeWebSocket();
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, dependencies);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: 'handoff-retry', content: '', options: { retryLastTurn: true } }));
    await flushMessages(); await flushMessages();
    assert.deepEqual(calls[1], { command: '/handoff preserve my Firefox work', model: 'provider/second', retry: false });
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: 'handoff-retry', content: '', options: { retryLastTurn: true } }));
    await flushMessages(); await flushMessages();
    assert.deepEqual(calls[2], { command: '', model: 'provider/second', retry: true }, 'successful command clears the retry intent');
  });
});


test('worker-confirmed unsubmitted prompt retries after reconnect with images and the new model', async () => {
  await withIsolatedDatabase(async () => {
    const id = 'early-prompt-retry';
    const images = [{ path: path.join(homedir(), '.gajae-app', 'assets', 'retry-qa.png') }];
    sessionsDb.createAppSession(id, 'gjc', '/workspace/retry');
    const calls: Array<{ content: string; options: Record<string, unknown> }> = [];
    let model = 'provider/first';
    const dependencies = {
      spawnFns: { gjc: (content: string, options: Record<string, unknown>, rawWriter: unknown) => {
        calls.push({ content, options });
        const writer = rawWriter as { setSessionId(value: string): void; send(value: unknown): void; sendComplete(input: { exitCode: number; aborted?: boolean }): void };
        writer.setSessionId(calls.length === 1 ? 'unpublished-first-id' : 'real-retry-id');
        writer.send({ kind: 'status', text: calls.length <= 2 ? 'prompt_not_started' : 'prompt_started' });
        writer.sendComplete({ exitCode: 0, aborted: true });
        return Promise.resolve();
      } },
      abortFns: { gjc: async () => false }, resolveToolApproval() {}, getPendingApprovalsForSession: () => [], resolveSessionModel: async () => model,
    };
    let socket = new FakeWebSocket();
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, dependencies);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: id, content: 'the request that never started', options: { images } }));
    await flushMessages(); await flushMessages();
    chatRunRegistry.clearAll();
    model = 'provider/second';
    socket = new FakeWebSocket();
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, dependencies);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: id, content: '', options: { retryLastTurn: true, retryCommand: '/handoff an older visible request' } }));
    await flushMessages(); await flushMessages();
    assert.equal(calls[1].content, 'the request that never started');
    assert.equal(calls[1].options.model, 'provider/second');
    assert.equal(calls[1].options.retryLastTurn, false);
    assert.equal(calls[1].options.resume, false, 'an unsubmitted first turn must not resume an unpublished session id');
    assert.equal(calls[1].options.sessionId, undefined);
    assert.equal((calls[1].options.images as { path: string }[])[0]?.path, images[0].path);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: id, content: '', options: { retryLastTurn: true } }));
    await flushMessages(); await flushMessages();
    assert.equal(calls[2].content, 'the request that never started');
    assert.equal(calls[2].options.resume, false, 'repeated startup cancellations must retain first-turn recovery');
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: id, content: '', options: { retryLastTurn: true } }));
    await flushMessages(); await flushMessages();
    assert.equal(calls[3].content, '');
    assert.equal(calls[3].options.retryLastTurn, true, 'once prompt starts, native retry must preserve the existing turn');
  });
});


test('Stop during model resolution never dispatches the cancelled prompt and keeps it retryable', async () => {
  await withIsolatedDatabase(async () => {
    const id = 'abort-before-dispatch';
    sessionsDb.createAppSession(id, 'gjc', '/workspace/retry');
    saveRetryCommand(id, '/handoff an older request');
    let release!: (model: string) => void;
    const pendingModel = new Promise<string>(resolve => { release = resolve; });
    const calls: string[] = [];
    let resolving = false;
    const dependencies = { spawnFns: { gjc: (content: string, _options: Record<string, unknown>, rawWriter: unknown) => { calls.push(content); (rawWriter as { sendComplete(input: { exitCode: number }): void }).sendComplete({ exitCode: 0 }); return Promise.resolve(); } }, abortFns: { gjc: async () => { assert.fail('there is no worker to abort yet'); } }, resolveToolApproval() {}, getPendingApprovalsForSession: () => [], resolveSessionModel: async () => { resolving = true; return pendingModel; } };
    const socket = new FakeWebSocket();
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'user-1' } } as never, dependencies);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: id, content: 'cancel before model resolves', options: {} }));
    await flushMessages();
    assert.equal(resolving, true);
    socket.emit('message', JSON.stringify({ type: 'chat.abort', sessionId: id }));
    await flushMessages();
    release('provider/model');
    await flushMessages(); await flushMessages();
    assert.deepEqual(calls, []);
    socket.emit('message', JSON.stringify({ type: 'chat.send', sessionId: id, content: '', options: { retryLastTurn: true } }));
    await flushMessages(); await flushMessages();
    assert.deepEqual(calls, ['cancel before model resolves']);
  });
});

test('a steer answer lost with its socket is repeated to the client that reconnects', async () => {
  const sockets: FakeWebSocket[] = [];
  let admit!: (accepted: boolean) => void;
  const connect = () => {
    const socket = new FakeWebSocket();
    sockets.push(socket);
    handleChatConnection(socket as unknown as WebSocket, { user: { id: 'steer-owner' } } as never, {
      spawnFns: { gjc: async () => {} }, abortFns: { gjc: () => false },
      steerFns: { gjc: () => new Promise<boolean>((resolve) => { admit = resolve; }) },
      resolveToolApproval() {}, getPendingApprovalsForSession: () => [],
    });
    return socket;
  };
  const dispatch = async (socket: FakeWebSocket, frame: unknown) => { socket.emit('message', JSON.stringify(frame)); await flushMessages(); };
  const answers = (socket: FakeWebSocket) => socket.sent.filter((frame) => frame.kind === 'chat_steered');
  const subscribe = (pendingSteers?: unknown) => ({ type: 'chat.subscribe', sessions: [{ sessionId: 'steer-session', lastSeq: 0, pendingSteers }] });
  try {
    const original = connect();
    chatRunRegistry.startRun({ appSessionId: 'steer-session', provider: 'gjc', providerSessionId: 'steer-native', connection: original as never, userId: null });
    await dispatch(original, { type: 'chat.steer', sessionId: 'steer-session', content: 'I got the map', requestId: 'steer-1' });

    // The phone suspends while compaction holds the admission, then returns.
    original.readyState = 3;
    original.emit('close');
    const early = connect();
    await dispatch(early, subscribe(['steer-1']));
    assert.deepEqual(answers(early), [], 'an undecided steer has no answer to repeat');
    admit(true);
    await flushMessages();
    assert.deepEqual(answers(original), []);
    assert.deepEqual(answers(early).map((frame) => [frame.requestId, frame.steered]), [['steer-1', true]], 'the replacement socket hears the decision live');

    const late = connect();
    await dispatch(late, subscribe(['steer-1', 'unknown', 7]));
    assert.deepEqual(answers(late).map((frame) => [frame.requestId, frame.steered, frame.content]), [['steer-1', true, 'I got the map']]);

    const uninterested = connect();
    await dispatch(uninterested, subscribe());
    await dispatch(uninterested, { type: 'chat.subscribe', sessions: [{ sessionId: 'other-session', lastSeq: 0, pendingSteers: ['steer-1'] }] });
    assert.deepEqual(answers(uninterested), [], 'an answer belongs to its own session and request');
  } finally {
    for (const socket of sockets) socket.emit('close');
    chatRunRegistry.clearAll();
  }
});

test('createScheduledChatTurn completes once prompt_started fires even if the turn later errors or aborts', async () => {
  await withIsolatedDatabase(async () => {
    const id = 'scheduled-after-admission';
    sessionsDb.createAppSession(id, 'gjc', '/workspace/scheduled');
    let nextCompletion: { exitCode: number; aborted?: boolean; throwError?: boolean } = { exitCode: 1 };
    let admittedCount = 0;
    const runScheduled = createScheduledChatTurn({
      spawnFns: {
        gjc: async (_content, _options, rawWriter) => {
          const writer = rawWriter as { send(value: unknown): void; sendComplete(input: { exitCode: number; aborted?: boolean }): void };
          writer.send({ kind: 'status', text: 'prompt_started' });
          if (nextCompletion.throwError) {
            writer.sendComplete({ exitCode: 1 });
            throw new Error('429 rate limit');
          }
          writer.sendComplete(nextCompletion);
        },
      },
      abortFns: { gjc: async () => false },
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      resolveSessionModel: async () => 'anthropic/claude-opus-5-6',
    });

    assert.equal(await runScheduled(id, 'queued follow-up', 1, 'anthropic/claude-opus-5-6', 'medium', undefined, () => { admittedCount += 1; }), 'completed');
    assert.equal(admittedCount, 1);

    nextCompletion = { exitCode: 0, aborted: true };
    assert.equal(await runScheduled(id, 'aborted after start', 1, 'anthropic/claude-opus-5-6', 'medium', undefined, () => { admittedCount += 1; }), 'completed');
    assert.equal(admittedCount, 2);

    nextCompletion = { exitCode: 1, throwError: true };
    assert.equal(await runScheduled(id, 'rate limited after start', 1, 'anthropic/claude-opus-5-6', 'medium', undefined, () => { admittedCount += 1; }), 'completed');
    assert.equal(admittedCount, 3);
    assert.equal(readUnsubmittedPrompt(id), null);
  });
});

test('createScheduledChatTurn reports failed or busy before prompt admission without saving unsubmittedPrompt', async () => {
  await withIsolatedDatabase(async () => {
    const id = 'scheduled-pre-admission-failure';
    sessionsDb.createAppSession(id, 'gjc', '/workspace/scheduled');
    let admittedCount = 0;
    let model = 'anthropic/claude-opus-5-6';
    const runScheduled = createScheduledChatTurn({
      spawnFns: {
        gjc: async (_content, _options, rawWriter) => {
          const writer = rawWriter as { send(value: unknown): void; sendComplete(input: { exitCode: number; aborted?: boolean }): void };
          writer.send({ kind: 'status', text: 'prompt_not_started' });
          writer.sendComplete({ exitCode: 0, aborted: true });
        },
      },
      abortFns: { gjc: async () => false },
      resolveToolApproval() {},
      getPendingApprovalsForSession: () => [],
      resolveSessionModel: async () => model,
    });

    assert.equal(await runScheduled(id, 'never started', 1, 'anthropic/claude-opus-5-6', 'medium', undefined, () => { admittedCount += 1; }), 'failed');
    assert.equal(admittedCount, 0);
    assert.equal(readUnsubmittedPrompt(id), null);

    model = 'anthropic/other';
    assert.equal(await runScheduled(id, 'wrong model', 1, 'anthropic/claude-opus-5-6', 'medium', undefined, () => { admittedCount += 1; }), 'failed');
    assert.equal(admittedCount, 0);

    const activeSocket = new FakeWebSocket();
    chatRunRegistry.startRun({ appSessionId: id, provider: 'gjc', providerSessionId: null, connection: activeSocket as never, userId: 1 });
    try {
      assert.equal(await runScheduled(id, 'session busy', 1, 'anthropic/other', 'medium', undefined, () => { admittedCount += 1; }), 'busy');
      assert.equal(admittedCount, 0);
    } finally {
      chatRunRegistry.clearAll();
    }
  });
});
