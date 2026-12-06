import assert from 'node:assert/strict';
import { test } from 'node:test';

import { acpMessages } from './acpMessages';
import type { AcpEvent } from './acpClient';

test('ACP message chunks, thoughts, tool updates and errors use normal chat rows', () => {
  const events: AcpEvent[] = [
    { seq: 1, kind: 'user', payload: { text: 'hello' } },
    { seq: 2, kind: 'update', payload: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'Think' } } } },
    { seq: 3, kind: 'update', payload: { update: { sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read', rawInput: { path: '/qa' } } } },
    { seq: 4, kind: 'update', payload: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed', content: [{ text: 'content' }] } } },
    { seq: 5, kind: 'update', payload: { update: { sessionUpdate: 'agent_message_chunk', messageId: 'answer', content: { text: 'Hello' } } } },
    { seq: 6, kind: 'update', payload: { update: { sessionUpdate: 'agent_message_chunk', messageId: 'answer', content: { text: ' world' } } } },
  ];
  const rows = acpMessages(events, true);
  assert.equal(rows.length, 4); assert.equal(rows[0].type, 'user'); assert.equal(rows[1].isThinking, true);
  assert.equal(rows[2].isToolUse, true); assert.equal(rows[2].toolResult?.isFinal, true); assert.equal(rows[2].toolResult?.content, 'content');
  assert.equal(rows[3].content, 'Hello world'); assert.equal(rows[3].isStreaming, true);
  assert.equal(acpMessages(events, false)[3].isStreaming, undefined);
});

test('ACP execution kinds use the native shell renderer and keep their command on updates', () => {
  const rows = acpMessages([
    { seq: 1, kind: 'update', payload: { update: { sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute', title: 'Bash', rawInput: { CommandLine: 'printf ACP_QA' } } } },
    { seq: 2, kind: 'update', payload: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ACP_QA' } }] } } },
  ], false);
  assert.equal(rows[0].toolName, 'bash');
  assert.deepEqual(rows[0].toolInput, { CommandLine: 'printf ACP_QA', command: 'printf ACP_QA' });
  assert.equal(rows[0].toolResult?.content, 'ACP_QA');
});


test('an agent sandbox startup failure is shown as a failed shell tool even if its RPC completed', () => {
  const rows = acpMessages([
    { seq: 1, kind: 'update', payload: { update: { sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute', rawInput: { CommandLine: 'printf QA' } } } },
    { seq: 2, kind: 'update', payload: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed', content: [{ text: 'Command failed to run: connecting to sandbox server: connection reset by peer' }] } } },
  ], false);
  assert.equal(rows[0].toolResult?.isError, true);
});


test('a final status-only update retains streamed tool output', () => {
  const rows = acpMessages([
    { seq: 1, kind: 'update', payload: { update: { sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute', title: 'printf QA' } } },
    { seq: 2, kind: 'update', payload: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'shell', rawOutput: { output: 'QA' } } } },
    { seq: 3, kind: 'update', payload: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed' } } },
  ], false);
  assert.equal(rows[0].toolResult?.content, 'QA');
  assert.equal(rows[0].toolResult?.isFinal, true);
});
