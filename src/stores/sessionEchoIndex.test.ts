import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';

import { chronological, createAssistantEchoMatcher, localUserIsPersisted, messageTime, userContent } from './sessionEchoIndex';
import type { NormalizedMessage } from './useSessionStore';

// Preserve the previous algorithm as an independent oracle for equivalence.
function previous(message: NormalizedMessage, server: NormalizedMessage[], realtime: NormalizedMessage[]) {
  const content = message.content?.trim();
  const targetAt = messageTime(message);
  if (!content || targetAt === null) return false;
  const diskIds = new Set(server.map(row => row.id).filter(Boolean));
  const pendingUsers = realtime.filter(row => userContent(row)
    && !diskIds.has(row.id)
    && !(row.id?.startsWith('local_') && localUserIsPersisted(row, server)));
  const users = [...server.filter(row => userContent(row)), ...pendingUsers].sort(chronological);
  let anchor: NormalizedMessage | undefined;
  for (const user of users) {
    const at = messageTime(user);
    if (at !== null && at <= targetAt) anchor = user;
  }
  const anchorIndex = anchor ? server.indexOf(anchor) : -1;
  if (anchor && anchorIndex < 0) return false;
  const began = anchorIndex + 1;
  let end = server.length;
  for (let index = began; index < server.length; index += 1) {
    if (server[index].kind === 'text' && server[index].role === 'user') { end = index; break; }
  }
  return server.slice(began, end).some((row) => (message.kind === 'thinking'
    ? row.kind === 'thinking'
    : row.kind === 'text' && row.role === 'assistant') && row.content?.trim() === content);
}

function row(id: string, seconds: number, kind: NormalizedMessage['kind'], content: string, role?: NormalizedMessage['role']): NormalizedMessage {
  return { id, sessionId: 'session', provider: 'gjc', timestamp: new Date(seconds * 1000).toISOString(), kind, content, role };
}
const compare = (server: NormalizedMessage[], realtime: NormalizedMessage[]) => {
  const match = createAssistantEchoMatcher(server, realtime, new Set(server.map(item => item.id).filter(Boolean)));
  assert.deepEqual(realtime.map(match), realtime.map(item => previous(item, server, realtime)));
};

test('echo indexing preserves pending turns, repeated text, equal timestamps and bounded-history behavior', () => {
  const server = [row('prefix', 0, 'text', 'same', 'assistant'), row('u1', 10, 'text', 'question', 'user'), row('a1', 11, 'text', 'same', 'assistant'), row('t1', 12, 'thinking', 'reason'), row('u2', 20, 'text', 'another', 'user'), row('a2', 21, 'text', 'different', 'assistant'), row('empty-user', 22, 'text', '', 'user'), row('after-empty', 23, 'text', 'other', 'assistant')];
  const realtime = [row('prefix-echo', 1, 'stream_delta', 'same'), row('local_duplicate', 10, 'text', 'question', 'user'), row('same-echo', 11, 'stream_delta', 'same'), row('reason-echo', 12, 'thinking', 'reason'), row('wrong-kind', 13, 'thinking', 'same'), row('repeat', 21, 'stream_delta', 'same'), row('empty-boundary', 23, 'stream_delta', 'other'), row('local_new', 24, 'text', 'new question', 'user'), row('pending-echo', 24, 'stream_delta', 'same'), { ...row('invalid', 25, 'thinking', 'reason'), timestamp: 'invalid' }];
  compare(server, realtime);
  compare([], realtime);
  compare([server[1], server[1], ...server.slice(2)], realtime);
  compare([...server].reverse(), realtime);
});

test('long transcript: index matches original output with far fewer timestamp reads', (t) => {
  let reads = 0;
  const counted = (message: NormalizedMessage): NormalizedMessage => {
    const timestamp = message.timestamp;
    return { ...message, get timestamp() { reads += 1; return timestamp; } };
  };
  const server = Array.from({ length: 2500 }, (_, i) => [counted(row(`u${i}`, i * 4, 'text', `question ${i}`, 'user')), counted(row(`a${i}`, i * 4 + 1, 'text', 'same', 'assistant'))]).flat();
  const realtime = Array.from({ length: 500 }, (_, i) => row(`echo${i}`, (2000 + i) * 4 + 1, 'stream_delta', 'same'));
  const before = performance.now();
  const expected = realtime.map(item => previous(item, server, realtime));
  const oldMs = performance.now() - before;
  const oldReads = reads;
  reads = 0;
  const after = performance.now();
  const match = createAssistantEchoMatcher(server, realtime, new Set(server.map(item => item.id)));
  const actual = realtime.map(match);
  const newMs = performance.now() - after;
  assert.deepEqual(actual, expected);
  assert.ok(oldReads > reads * 100, `expected at least 100x fewer timestamp reads: ${oldReads} vs ${reads}`);
  t.diagnostic(`5000 persisted rows / 500 echoes: timestamp reads ${oldReads} -> ${reads}; elapsed ${oldMs.toFixed(1)} ms -> ${newMs.toFixed(1)} ms (timing is diagnostic only)`);
});
