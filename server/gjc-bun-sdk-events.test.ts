import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { resolveToolImageAssetFile } from './shared/image-attachments.js';
import { forwardPromptTerminal, forwardSdkEvent, type SdkRunState } from './gjc-bun-sdk-events.js';

type Sent = Record<string, unknown>;

function collector() {
  const messages: Sent[] = [];
  const writer = { send: (value: unknown) => { messages.push(value as Sent); } };
  const state: SdkRunState = { abortRequested: false, abortPending: false, terminalEmitted: false, finalError: false };
  return { messages, writer, state };
}

function forward(events: unknown[]) {
  const { messages, writer, state } = collector();
  for (const event of events) forwardSdkEvent(event, writer, state);
  return { messages, state, writer };
}

const first = (messages: Sent[], kind: string) => messages.find((message) => message.kind === kind);
const all = (messages: Sent[], kind: string) => messages.filter((message) => message.kind === kind);

/*
 * The mapped field names are the whole point of this module: the browser reads
 * `toolId`/`toolInput`/`content`, so emitting the SDK's own `toolCallId`/`args`/
 * `result` names renders an empty tool card and an "Unknown error" row without
 * failing anywhere. These assertions pin the contract.
 */

test('tool_execution_start emits the app tool_use contract, not SDK field names', () => {
  const { messages } = forward([
    { type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'bash', args: { command: 'ls' }, intent: 'List the directory' },
  ]);

  const toolUse = first(messages, 'tool_use');
  assert.ok(toolUse, 'a tool_use message is emitted');
  assert.equal(toolUse.toolId, 'call-1');
  assert.deepEqual(toolUse.toolInput, { command: 'ls' });
  assert.equal(toolUse.toolName, 'bash');
  assert.equal(toolUse.displayText, 'List the directory');
  assert.ok(!('toolCallId' in toolUse), 'the SDK id field never reaches the browser contract');
  assert.ok(!('args' in toolUse), 'the SDK args field never reaches the browser contract');
});

test('tool_execution_start without an intent omits displayText entirely', () => {
  const { messages } = forward([{ type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'read', args: {} }]);
  assert.ok(!('displayText' in first(messages, 'tool_use')!));
});

test('tool_execution_end pairs its result to the tool_use by toolId', () => {
  const { messages } = forward([
    { type: 'tool_execution_start', toolCallId: 'call-7', toolName: 'read', args: { path: 'a.ts' } },
    // The SDK always wraps a result in an AgentToolResult envelope.
    { type: 'tool_execution_end', toolCallId: 'call-7', toolName: 'read', result: { content: [{ type: 'text', text: 'file body' }] }, isError: false },
  ]);

  const toolResult = first(messages, 'tool_result');
  assert.ok(toolResult);
  assert.equal(toolResult.toolId, 'call-7', 'shares the tool_use id so the UI can attach it');
  assert.equal(toolResult.content, 'file body', 'the envelope is flattened, not serialized');
  assert.equal(toolResult.isError, false);
});

test('multi-part tool output is concatenated in order', () => {
  const { messages } = forward([
    { type: 'tool_execution_end', toolCallId: 'c', toolName: 'bash', result: { content: [{ type: 'text', text: 'line1\n' }, { type: 'text', text: 'line2' }], details: { exitCode: 0 } }, isError: false },
  ]);
  assert.equal(first(messages, 'tool_result')!.content, 'line1\nline2');
});

test('an image tool result never inlines its base64 payload', () => {
  const bytes = 'A'.repeat(4096);
  const { messages } = forward([
    { type: 'tool_execution_end', toolCallId: 'c', toolName: 'read', result: { content: [{ type: 'image', data: bytes, mimeType: 'image/png' }] }, isError: false },
  ]);

  const content = String(first(messages, 'tool_result')!.content);
  assert.ok(!content.includes(bytes), 'base64 must never become chat text');
  assert.equal(content, '[image]');
});

test('a tool result that is a bare content array is flattened too', () => {
  const { messages } = forward([
    { type: 'tool_execution_end', toolCallId: 'c', toolName: 'grep', result: [{ type: 'text', text: 'match' }], isError: false },
  ]);
  assert.equal(first(messages, 'tool_result')!.content, 'match');
});

test('an unrecognized result shape still serializes rather than vanishing', () => {
  const { messages } = forward([
    { type: 'tool_execution_end', toolCallId: 'call-8', toolName: 'grep', result: { matches: 2 }, isError: false },
  ]);
  assert.equal(first(messages, 'tool_result')!.content, JSON.stringify({ matches: 2 }, null, 2));
});

test('tool_execution_update forwards late output such as a backgrounded job result', () => {
  const { messages } = forward([
    { type: 'tool_execution_start', toolCallId: 'bg-1', toolName: 'bash', args: { command: 'sleep 60' } },
    { type: 'tool_execution_end', toolCallId: 'bg-1', toolName: 'bash', result: 'Background job started', isError: false },
    // The SDK names this payload `partialResult`, and it carries no error flag.
    { type: 'tool_execution_update', toolCallId: 'bg-1', toolName: 'bash', args: {}, partialResult: { content: [{ type: 'text', text: 'done' }] } },
  ]);

  const results = all(messages, 'tool_result');
  assert.equal(results.length, 2);
  assert.equal(results[1].toolId, 'bg-1', 'the later result replaces the earlier one under the same id');
  assert.equal(results[1].content, 'done');
  assert.equal(results[1].isError, false);
  assert.equal(results[1].isFinal, false);
});

test('an empty tool_execution_update emits nothing', () => {
  const { messages } = forward([{ type: 'tool_execution_update', toolCallId: 'x', args: {}, partialResult: undefined }]);
  assert.equal(all(messages, 'tool_result').length, 0);
});

test('tool_execution_update preserves structured output even without display text', () => {
  // The SDK bash tool emits the live terminal ID before any stdout exists.
  const details = { terminalId: 'terminal-1' };
  const { messages } = forward([
    { type: 'tool_execution_start', toolCallId: 'terminal-call', toolName: 'bash', args: { command: 'pwd' } },
    { type: 'tool_execution_update', toolCallId: 'terminal-call', partialResult: { content: [], details } },
  ]);
  assert.deepEqual(first(messages, 'tool_result'), {
    kind: 'tool_result', toolId: 'terminal-call', content: '', isError: false, isFinal: false, toolUseResult: details,
  });
});

test('a background tool update keeps its latest structured result after tool_execution_end', () => {
  const running = { async: { state: 'running', jobId: 'job-1', type: 'bash' } };
  const completed = { async: { state: 'completed', jobId: 'job-1', type: 'bash' } };
  const { messages } = forward([
    { type: 'tool_execution_end', toolCallId: 'bg-1', toolName: 'bash', result: { content: [{ type: 'text', text: 'Background job started' }], details: running } },
    { type: 'tool_execution_update', toolCallId: 'bg-1', partialResult: { content: [{ type: 'text', text: 'done' }], details: completed } },
  ]);
  const result = all(messages, 'tool_result').at(-1);
  assert.equal(result?.toolId, 'bg-1');
  assert.equal(result?.content, 'done');
  assert.deepEqual(result?.toolUseResult, completed);
});

test('tool_execution_update preserves explicit errors on the SDK result envelope', () => {
  for (const content of [[], [{ type: 'text', text: 'Partial execution failed' }]]) {
    const { messages } = forward([
      { type: 'tool_execution_update', toolCallId: 'failed', partialResult: { content, isError: true } },
    ]);
    const result = first(messages, 'tool_result');
    assert.ok(result, 'an error-only update still reaches the app');
    assert.equal(result.isError, true);
    assert.equal(result.isFinal, false, 'an error update does not invent a terminal event');
  }
});

test('a failed turn forwards the provider reason instead of the fixed string', () => {
  const { messages, state } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'context window exceeded', content: [] } },
  ]);

  assert.equal(state.finalError, true);
  assert.equal(first(messages, 'error')!.content, 'context window exceeded');
});

test('a failed turn with no reason still falls back to the safe fixed string', () => {
  const { messages } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'error', content: [] } },
  ]);
  assert.equal(first(messages, 'error')!.content, 'GJC run failed.');
});

test('a missing credential names the provider sign-in instead of the generic failure', () => {
  const { messages, state } = forward([
    { type: 'message_end', message: {
      role: 'assistant', stopReason: 'error', errorMessage: 'Agent run failed.',
      errorCode: 'provider_unavailable', provider: 'anthropic', content: [],
    } },
  ]);

  const content = String(first(messages, 'error')!.content);
  assert.match(content, /Claude sign-in/);
  assert.match(content, /Sign in again/);
  assert.equal(state.failureKind, 'auth', 'the terminal frame carries the auth cause');
});

test('a structured auth diagnostic names the provider without the credential code', () => {
  const { messages, state } = forward([
    { type: 'message_end', message: {
      role: 'assistant', stopReason: 'error', errorMessage: 'Agent run failed.',
      provider: 'openai-codex', providerDiagnostic: { category: 'auth' }, content: [],
    } },
  ]);

  assert.match(String(first(messages, 'error')!.content), /ChatGPT sign-in/);
  assert.equal(state.failureKind, 'auth');
});

test('an SDK-side abort is recorded so a truncated turn cannot read as complete', () => {
  const { messages } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', errorMessage: 'stream idle timeout', content: [{ text: 'partial' }] } },
  ]);

  assert.equal(first(messages, 'stream_end')!.content, 'partial');
  const notice = first(messages, 'system_notice');
  assert.ok(notice, 'the abort is surfaced');
  assert.equal(notice.level, 'warning');
  assert.equal(notice.content, 'stream idle timeout');
});

test('a user-requested stop is not reported back as an unexpected interruption', () => {
  const { messages, writer } = collector();
  // The adapter sets abortPending synchronously, then awaits session.abort();
  // the SDK emits the aborted message_end inside that await.
  const state: SdkRunState = { abortRequested: false, abortPending: true, terminalEmitted: false, finalError: false };
  forwardSdkEvent(
    { type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', content: [{ text: 'partial' }] } },
    writer,
    state,
  );

  assert.equal(all(messages, 'system_notice').length, 0, 'the user already knows they pressed Stop');
  assert.equal(first(messages, 'stream_end')!.content, 'partial', 'the partial answer is still kept');
});

test('an ordinary completed turn emits no notice', () => {
  const { messages } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ text: 'done' }] } },
  ]);
  assert.equal(all(messages, 'system_notice').length, 0);
});

test('usage is translated onto the token-budget shape the composer reads', () => {
  const { messages } = forward([
    {
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        content: [{ text: 'hi' }],
        usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 3, totalTokens: 128 },
      },
    },
  ]);

  const budget = messages.find((message) => message.text === 'token_budget')?.tokenBudget as Record<string, unknown>;
  assert.ok(budget, 'a token budget is emitted');
  assert.equal(budget.used, 128, 'TokenUsageSummary reads `used`, not `totalTokens`');
  assert.equal(budget.inputTokens, 100);
  assert.equal(budget.outputTokens, 20);
  assert.equal(budget.cacheTokens, 8);
  assert.deepEqual(budget.breakdown, { input: 100, output: 20 });
});

test('a zero-token usage emits no budget rather than an empty pill', () => {
  const { messages } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } } },
  ]);
  assert.equal(messages.some((message) => message.text === 'token_budget'), false);
});

test('auto-compaction reports its phase and its outcome', () => {
  const { messages } = forward([
    { type: 'auto_compaction_start', reason: 'overflow', action: 'context-full' },
    { type: 'auto_compaction_end', action: 'context-full', result: {}, aborted: false, willRetry: false },
  ]);

  assert.match(String(first(messages, 'status')!.text), /Context overflow detected/);
  assert.equal(first(messages, 'system_notice')!.level, 'info');
});

test('a finished phase clears its activity label instead of leaving it stuck', () => {
  const compaction = forward([
    { type: 'auto_compaction_start', reason: 'overflow', action: 'context-full' },
    { type: 'auto_compaction_end', action: 'context-full', result: {}, aborted: false, willRetry: false },
  ]);
  assert.equal(all(compaction.messages, 'status').at(-1)!.text, '');

  const retry = forward([
    { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: 'overloaded' },
    { type: 'auto_retry_end', success: true, attempt: 1 },
  ]);
  assert.equal(all(retry.messages, 'status').at(-1)!.text, '');
});

test('a cancelled compaction is reported as cancelled, not as a failure', () => {
  const { messages } = forward([{ type: 'auto_compaction_end', action: 'context-full', aborted: true, willRetry: false }]);
  const notice = first(messages, 'system_notice')!;
  assert.equal(notice.level, 'info');
  assert.match(String(notice.content), /cancelled/i);
});

test('a benign skipped compaction stays silent', () => {
  const { messages } = forward([{ type: 'auto_compaction_end', action: 'context-full', skipped: true, aborted: false, willRetry: false }]);
  assert.equal(all(messages, 'system_notice').length, 0);
});

test('a recovery that will not auto-continue says so, rather than reading as success', () => {
  const { messages } = forward([{
    type: 'auto_compaction_end',
    action: 'context-full',
    result: {},
    aborted: false,
    willRetry: false,
    continuationSkipReason: 'auto_continue_disabled_non_resumable_tail',
  }]);

  const notice = first(messages, 'system_notice')!;
  assert.equal(notice.level, 'warning');
  assert.match(String(notice.content), /not resumed/i);
});

test('auto-retry surfaces the attempt, the delay, and the reason', () => {
  const { messages } = forward([
    { type: 'auto_retry_start', attempt: 2, maxAttempts: 5, delayMs: 4000, errorMessage: 'overloaded' },
  ]);

  const text = String(first(messages, 'status')!.text);
  assert.match(text, /2\/5/);
  assert.match(text, /4s/);
  assert.match(text, /overloaded/);
  const notice = first(messages, 'system_notice');
  assert.ok(notice, 'the retry leaves a row in the transcript, not only a footer label');
  assert.equal(notice.level, 'warning');
  assert.match(String(notice.content), /Retrying \(2\/5\) in 4s/);
});

test('a usage-limit failure is classified on the terminal frame', () => {
  const { messages, state, writer } = collector();
  forwardSdkEvent({ type: 'auto_retry_end', success: false, attempt: 5, finalError: 'usage limit reached' }, writer, state);
  forwardPromptTerminal(writer, state, new Error('usage limit reached'));

  const terminal = first(messages, 'complete');
  assert.equal(terminal?.exitCode, 1);
  assert.equal(terminal?.failureKind, 'usage_limit');
});

test('only an exhausted retry leaves a row behind', () => {
  // The SDK names these `success` and `finalError`.
  assert.equal(all(forward([{ type: 'auto_retry_end', success: true, attempt: 2 }]).messages, 'system_notice').length, 0);
  const exhausted = forward([{ type: 'auto_retry_end', success: false, attempt: 5, finalError: 'still overloaded' }]);
  const notice = first(exhausted.messages, 'system_notice')!;
  assert.equal(notice.level, 'error');
  assert.equal(notice.content, 'still overloaded');
});

test('a model fallback is recorded because the user did not choose it', () => {
  const { messages } = forward([
    { type: 'model_fallback_switched', from: 'opus', to: 'sonnet', reason: 'rate limited' },
  ]);

  const notice = first(messages, 'system_notice')!;
  assert.equal(notice.level, 'warning');
  assert.match(String(notice.content), /from opus to sonnet/);
  assert.match(String(notice.content), /rate limited/);
});

test('notice level maps onto the notice severities and keeps its source', () => {
  const { messages } = forward([
    { type: 'notice', level: 'error', message: 'quota exhausted', source: 'billing' },
    { type: 'notice', level: 'warning', message: 'slow provider' },
    { type: 'notice', level: 'info', message: 'plugin loaded' },
  ]);

  const notices = all(messages, 'system_notice');
  assert.deepEqual(notices.map((notice) => notice.level), ['error', 'warning', 'info']);
  assert.equal(notices[0].content, 'billing: quota exhausted');
});

test('an empty notice is dropped rather than rendered as a blank row', () => {
  assert.equal(all(forward([{ type: 'notice', level: 'info', message: '   ' }]).messages, 'system_notice').length, 0);
});

test('oversized provider text is bounded before it reaches the browser', () => {
  const { messages } = forward([{ type: 'notice', level: 'error', message: 'x'.repeat(5000) }]);
  const content = String(first(messages, 'system_notice')!.content);
  assert.ok(content.length < 5000);
  assert.ok(content.endsWith('…'));
});

test('a user-requested abort suppresses every event, as before', () => {
  const { messages, writer } = collector();
  const state: SdkRunState = { abortRequested: true, abortPending: true, terminalEmitted: false, finalError: false };
  forwardSdkEvent({ type: 'notice', level: 'error', message: 'ignored' }, writer, state);
  forwardSdkEvent({ type: 'tool_execution_start', toolCallId: 'a', toolName: 'b', args: {} }, writer, state);
  forwardPromptTerminal(writer, state);
  assert.equal(messages.length, 0);
});

test('unknown event types are still ignored without throwing', () => {
  const { messages } = forward([{ type: 'goal_updated', goal: 'x' }, { type: 'turn_start' }, {}]);
  assert.equal(messages.length, 0);
});

test('the terminal failure text stays on the field the browser renders', () => {
  const { messages, writer, state } = collector();
  forwardPromptTerminal(writer, state, new Error('super-secret stderr /cwd argv'));
  const error = first(messages, 'error')!;
  assert.equal(error.content, 'GJC run failed.');
  assert.ok(!JSON.stringify(messages).includes('super-secret'), 'raw runtime text is never forwarded');
  assert.equal(first(messages, 'complete')!.exitCode, 1);
});

/*
 * Structured tool details.
 *
 * The runtime returns `{ content, details }`, where `details` is the typed
 * per-tool record. Only `content` used to cross this boundary, so a tool card
 * could do nothing but re-parse the string this module had just produced.
 */

test('tool_execution_end forwards the runtime details as toolUseResult', () => {
  const { messages } = forward([
    {
      type: 'tool_execution_end',
      toolCallId: 'call-1',
      toolName: 'read',
      result: {
        content: [{ type: 'text', text: '# AGENTS.md' }],
        details: { kind: 'file', resolvedPath: '/repo/AGENTS.md' },
      },
      isError: false,
    },
  ]);

  const result = first(messages, 'tool_result');
  assert.equal(result?.content, '# AGENTS.md');
  // Same slot the history path fills, and the one the browser already reads.
  assert.deepEqual(result?.toolUseResult, { kind: 'file', resolvedPath: '/repo/AGENTS.md' });
});

test('a result without details reports no structure rather than an empty object', () => {
  // A card must be able to tell "this tool has no structure" from "there was
  // structure"; an empty object claims the second.
  const shapes: unknown[] = [
    'plain string output',
    [{ type: 'text', text: 'parts only' }],
    { content: [{ type: 'text', text: 'no details key' }] },
    { content: [], details: {} },
    { content: [], details: 'not an object' },
    { content: [], details: null },
  ];

  for (const result of shapes) {
    const { messages } = forward([
      { type: 'tool_execution_end', toolCallId: 'c', toolName: 'bash', result, isError: false },
    ]);
    assert.equal(first(messages, 'tool_result')?.toolUseResult, undefined);
  }
});

test('a malformed tool result never takes the turn down', () => {
  for (const result of [undefined, null, 42, () => undefined]) {
    assert.doesNotThrow(() => forward([
      { type: 'tool_execution_end', toolCallId: 'c', toolName: 'bash', result, isError: false },
    ]));
  }
});

test('the live path emits the same details shape the transcript persists', () => {
  // Parity is the point. A card that renders richly during a turn and degrades
  // after a refresh is worse than one that is consistently plain, so the live
  // event and the persisted `role: "toolResult"` message must land the same
  // value in the same field.
  const details = { kind: 'file', resolvedPath: '/repo/AGENTS.md', spillEligible: true };

  const { messages } = forward([
    {
      type: 'tool_execution_end',
      toolCallId: 'call-1',
      toolName: 'read',
      result: { content: [{ type: 'text', text: 'body' }], details },
      isError: false,
    },
  ]);
  const live = first(messages, 'tool_result');

  // What the history reader builds from the same call, per the persisted shape
  // `{ role: 'toolResult', toolCallId, content: [...], details }`.
  const history = { toolId: 'call-1', content: 'body', toolUseResult: details };

  assert.equal(live?.toolId, history.toolId);
  assert.equal(live?.content, history.content);
  assert.deepEqual(live?.toolUseResult, history.toolUseResult);
});

test('reasoning streams as thinking_delta previews and still ends in one thinking record', () => {
  const update = (assistantMessageEvent: Record<string, unknown>) => ({ type: 'message_update', assistantMessageEvent });
  const { messages } = forward([
    update({ type: 'thinking_start' }),
    update({ type: 'thinking_delta', delta: 'Weigh ' }),
    update({ type: 'reasoning_summary_delta', delta: 'the options' }),
    update({ type: 'thinking_delta', delta: '' }),
    update({ type: 'thinking_end', content: 'Weigh the options' }),
    update({ type: 'text_delta', delta: 'Answer' }),
  ]);

  assert.deepEqual(all(messages, 'thinking_delta').map((message) => message.content), ['Weigh ', 'the options']);
  assert.deepEqual(all(messages, 'thinking').map((message) => message.content), ['Weigh the options']);
  assert.deepEqual(messages.map((message) => message.kind), ['thinking_delta', 'thinking_delta', 'thinking', 'stream_delta']);
});


test('compaction publication failure takes precedence over success and does not leak diagnostics', () => {
  for (const action of ['context-full', 'handoff']) {
    const { messages } = forward([
      { type: 'auto_compaction_start', reason: 'overflow', action },
      { type: 'auto_compaction_end', action, result: {}, aborted: false,
        publicationError: { message: 'private diagnostic', attemptedId: 'private-transcript' } },
    ]);
    const notices = all(messages, 'system_notice');
    assert.equal(notices.length, 1);
    assert.equal(notices[0].level, 'warning');
    assert.match(String(notices[0].content), /could not confirm conversation history was saved/u);
    assert.doesNotMatch(JSON.stringify(messages), /private diagnostic|private-transcript/u);
    assert.equal(all(messages, 'status').at(-1)!.text, '');
  }
});

test('valid screenshot blocks become temporary image references without inline bytes', () => {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/1sAAAAASUVORK5CYII=';
  const result = { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'image', data, mimeType: 'image/png' }] };
  const { messages } = forward([{ type: 'tool_execution_end', toolCallId: 'screenshot', result, isError: false }]);
  const frame = first(messages, 'tool_result')!;
  const images = frame.images as { path: string }[];
  assert.equal(images.length, 1);
  assert.match(images[0].path, /^tool-[a-f0-9]{64}\.png$/u);
  assert.deepEqual(readFileSync(resolveToolImageAssetFile(images[0].path)!), Buffer.from(data, 'base64'));
  assert.doesNotMatch(JSON.stringify(frame), /iVBORw0KGgo/);
});


test('a successful assistant reply after context recovery clears the failed attempt', () => {
  const { messages, writer, state } = collector();
  forwardSdkEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'context_length_exceeded' } }, writer, state);
  forwardSdkEvent({ type: 'auto_compaction_end', action: 'context-full', result: {}, aborted: false }, writer, state);
  forwardSdkEvent({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Recovered' }] } }, writer, state);
  forwardPromptTerminal(writer, state);
  assert.equal(first(messages, 'complete')?.exitCode, 0);
  assert.equal(state.failureKind, undefined);
});

test('a thrown context error reaches the web app as a fixed actionable failure', () => {
  const { messages, writer, state } = collector();
  forwardPromptTerminal(writer, state, new Error('context_length_exceeded: private diagnostics'));
  assert.equal(first(messages, 'complete')?.failureKind, 'context_overflow');
  assert.match(String(first(messages, 'error')?.content), /context window/);
  assert.doesNotMatch(JSON.stringify(messages), /private diagnostics/);
});

test('emptyStop tracks whether a stop turn produced visible text or tool calls', () => {
  const { state: thinkingOnly } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: 'hmm' }] } },
  ]);
  assert.equal(thinkingOnly.emptyStop, true);

  const { state: withText } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Answer' }] } },
  ]);
  assert.equal(withText.emptyStop, false);

  const { state: withTool } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'toolCall', id: '1', name: 'read', arguments: {} }] } },
  ]);
  assert.equal(withTool.emptyStop, false);

  const { state: withError } = forward([
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: 'hmm' }] } },
    { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'boom', content: [] } },
  ]);
  assert.equal(withError.emptyStop, false);
});
