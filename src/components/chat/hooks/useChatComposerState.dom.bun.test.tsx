import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import type { FormEvent } from 'react';
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';

import type { Project, ProjectSession } from '../../../types/app';
import { resetComposerFreezeForTests } from '../../../shared/composerFreeze';
import { useQuickChatStore } from '../../../stores/useQuickChatStore';
import { draftInputKey, readQueuedMessages, writeQueuedMessages } from '../utils/chatStorage';

import { useChatComposerState } from './useChatComposerState';

/*
 * Drafts belong to a conversation, and the wiring that makes that true lives
 * in effects: which key is read when the session in view changes, and which
 * key the next keystroke is written under. A static render cannot reach either,
 * which is why the original bug - opening a second conversation and finding the
 * first one's unsent text, then overwriting it - survived a green suite.
 */

const project: Project = {
  projectId: 'proj-1',
  displayName: 'Project one',
  fullPath: '/repos/project-one',
  origin: 'explicit',
};

const session = (id: string): ProjectSession => ({ id, __provider: 'gjc', summary: `Session ${id}` } as ProjectSession);

const baseArgs = {
  selectedProject: project,
  selectedSession: null as ProjectSession | null,
  currentSessionId: null as string | null,
  gjcModel: 'gjc/test-model',
  reasoningEffort: 'default',
  isLoading: false,
  canAbortSession: false,
  tokenBudget: null,
  sendMessage: (_message: unknown) => {},
  scrollToBottom: () => undefined,
  addMessage: (_message: unknown) => {},
  setIsUserScrolledUp: () => undefined,
  setPendingPermissionRequests: () => undefined,
};

type ComposerArgs = Parameters<typeof useChatComposerState>[0];
const composer = (overrides: Partial<ComposerArgs> = {}) =>
  renderHook(
    (props: Partial<ComposerArgs>) => useChatComposerState({ ...baseArgs, ...props }),
    { initialProps: overrides },
  );

// The composer fetches slash commands and mentionable files on mount. There is
// no server here, and a real socket error is noise that has nothing to do with
// what these tests assert.
globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/api/chat-schedules')
  // These tests cover the local queue, which is the path a server that does
  // not own the message leaves in place.
  ? new Response('{}', { status: 404 })
  : new Response('[]', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })) as typeof fetch;

afterEach(() => {
  cleanup();
  resetComposerFreezeForTests();
  useQuickChatStore.getState().clear();
  localStorage.clear();
});

test('the telemetry panel names the session model, not the standing choice from another chat', () => {
  const view = composer({
    selectedSession: session('session-a'),
    // The browser remembers the model the user picked in a different session.
    gjcModel: 'gjc/recent-choice',
    telemetryModel: 'gjc/session-model',
    tokenBudget: { used: 12, inputTokens: 10, outputTokens: 2 },
  });

  act(() => { view.result.current.showCostModal(); });

  const payload = view.result.current.commandModalPayload as { kind?: string; data?: { model?: string } } | null;
  assert.equal(payload?.kind, 'cost');
  assert.equal(payload?.data?.model, 'gjc/session-model');
});

// A chat that has not reported a model yet has no session answer to give, so
// the standing choice is still the honest label there.
test('a session with no reported model falls back to the standing choice', () => {
  const view = composer({ telemetryModel: null, gjcModel: 'gjc/default-choice', tokenBudget: { used: 3 } });

  act(() => { view.result.current.showCostModal(); });

  const payload = view.result.current.commandModalPayload as { data?: { model?: string } } | null;
  assert.equal(payload?.data?.model, 'gjc/default-choice');
});

test('typing in one session does not reach another session in the same project', () => {
  const view = composer({ selectedSession: session('session-a') });

  act(() => { view.result.current.setInput('draft for A'); });
  view.rerender({ selectedSession: session('session-b') });
  act(() => { view.result.current.setInput('draft for B'); });

  assert.equal(localStorage.getItem(draftInputKey('proj-1', 'session-a')), 'draft for A');
  assert.equal(localStorage.getItem(draftInputKey('proj-1', 'session-b')), 'draft for B');
});

test('switching back to a session restores that session own draft', () => {
  const view = composer({ selectedSession: session('session-a') });

  act(() => { view.result.current.setInput('draft for A'); });
  view.rerender({ selectedSession: session('session-b') });
  act(() => { view.result.current.setInput('draft for B'); });
  view.rerender({ selectedSession: session('session-a') });

  assert.equal(view.result.current.input, 'draft for A');
});

test('opening a session with no draft shows an empty composer, not the last one', () => {
  // The regression in its most visible form: the previous conversation's text
  // appearing in a composer that should be blank.
  const view = composer({ selectedSession: session('session-a') });

  act(() => { view.result.current.setInput('draft for A'); });
  view.rerender({ selectedSession: session('session-fresh') });

  assert.equal(view.result.current.input, '');
});

test('a draft typed before any session exists is loaded back into the same chat', () => {
  const view = composer({ selectedSession: null, currentSessionId: null });

  act(() => { view.result.current.setInput('typed before the session existed'); });

  assert.equal(
    localStorage.getItem(draftInputKey('proj-1')),
    'typed before the session existed',
    'a chat with no session yet keeps its text in the project slot',
  );

  view.unmount();
  const reopened = composer({ selectedSession: null, currentSessionId: null });
  assert.equal(reopened.result.current.input, 'typed before the session existed');
});

test('an established session leaves the unstarted chat draft where it is', () => {
  // Both slots exist at once, and they are not the same conversation.
  localStorage.setItem(draftInputKey('proj-1'), 'typed into the new chat');

  const view = composer({ selectedSession: session('session-a') });
  act(() => { view.result.current.setInput('draft for A'); });

  assert.equal(localStorage.getItem(draftInputKey('proj-1')), 'typed into the new chat');
  assert.equal(localStorage.getItem(draftInputKey('proj-1', 'session-a')), 'draft for A');
});

test('clearing the composer removes the stored draft rather than storing an empty one', () => {
  const view = composer({ selectedSession: session('session-a') });

  act(() => { view.result.current.setInput('draft for A'); });
  act(() => { view.result.current.setInput(''); });

  assert.equal(localStorage.getItem(draftInputKey('proj-1', 'session-a')), null);
});

const submit = () => ({ preventDefault() {} }) as never;
const typeText = (view: ReturnType<typeof composer>, text: string) => act(() => {
  view.result.current.handleInputChange({ target: { value: text, selectionStart: text.length } } as never);
});

test('pasting a Unix directory path sends as a normal message and queues normally during a run', async () => {
  const path = '/mnt/cache/downloads/shows/The Last Man on Earth (2015) S01-S04 (1080p AMZN WEB-DL x265 10bit EAC3 5.1 Celdra) [QxR]';
  const sent: Array<{ type: string; content: string }> = [];
  const messages: unknown[] = [];
  const callbacks = { sendMessage: (message: unknown) => { sent.push(message as typeof sent[number]); }, addMessage: (message: unknown) => { messages.push(message); } };
  const view = composer({ selectedSession: session('a'), ...callbacks });
  typeText(view, path);
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.deepEqual(sent.map(({ type, content }) => ({ type, content })), [{ type: 'chat.send', content: path }]);
  assert.equal(messages.some((message) => (message as { type?: string }).type === 'error'), false);

  view.rerender({ selectedSession: session('a'), isLoading: true, ...callbacks });
  typeText(view, path);
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), [path]);
  assert.equal(sent.length, 1, 'the busy path must queue rather than dispatch a runtime command');
});

test('a follow-up queued during a run is owned by the server so this tab can close', async () => {
  const requests: Array<{ url: string; method: string | undefined; body: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method, body: String(init?.body ?? '') });
    if (String(input).includes('/api/chat-schedules')) return new Response(JSON.stringify({ id: 'queued-task' }), { status: 201 });
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const view = composer({
      selectedSession: session('a'),
      isLoading: true,
      gjcModel: 'anthropic/claude-sonnet-5',
      reasoningEffort: 'high',
    });
    typeText(view, 'send this after the turn');
    await act(async () => { await view.result.current.handleSubmit(submit()); });

    const queued = requests.find((request) => request.url.includes('/api/chat-schedules'));
    assert.equal(queued?.method, 'POST');
    const { requestId, ...request } = JSON.parse(queued?.body ?? '{}');
    assert.match(requestId, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.deepEqual(request, {
      sessionId: 'a', model: 'anthropic/claude-sonnet-5', effort: 'high',
      prompt: 'send this after the turn', mode: 'idle', authorized: true,
    });
    assert.deepEqual(view.result.current.queuedDrafts, [], 'the device keeps no second copy that could send it again');
    assert.equal(view.result.current.input, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a follow-up the server refuses stays in the local queue', async () => {
  const view = composer({ selectedSession: session('a'), isLoading: true });
  typeText(view, 'keep this on the device');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['keep this on the device']);
});

test('a /btw question opens immediately during a running turn without touching the queue', async () => {
  const sent: unknown[] = [];
  const questions: string[] = [];
  const view = composer({ selectedSession: session('a'), isLoading: true,
    sendMessage: (message) => { sent.push(message); },
    onOpenSideChat: (question) => { questions.push(question); } });
  typeText(view, 'normal follow-up');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  typeText(view, '/btw what is happening?');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.deepEqual(questions, ['what is happening?']);
  assert.deepEqual(sent, []);
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['normal follow-up']);
  assert.equal(view.result.current.input, '');
});

test('automatic queue dispatch keeps the model and effort chosen when queued', async () => {
  const sent: unknown[] = [];
  const sendMessage = (message: unknown) => { sent.push(message); };
  writeQueuedMessages('a', [{ content: 'queued work', options: { model: 'queued-model', effort: 'xhigh', sessionSummary: 'queued summary' } }]);
  const view = composer({ selectedSession: session('a'), isLoading: true, sendMessage });
  view.rerender({ selectedSession: session('a'), isLoading: false, gjcModel: 'different-model', reasoningEffort: 'low', sendMessage });
  await waitFor(() => assert.equal(sent.length, 1));
  assert.deepEqual(sent[0], {
    type: 'chat.send', sessionId: 'a', content: 'queued work',
    options: { model: 'queued-model', effort: 'xhigh', sessionSummary: 'queued summary', images: [], goalUiVersion: 1 },
  });
});

test('steering acknowledgements affect their owning queue even when another session steers identical text', () => {
  const echoed: unknown[] = [];
  const addMessage = (message: unknown) => { echoed.push(message); };
  const view = composer({ selectedSession: session('a'), isLoading: true, addMessage });
  typeText(view, 'same steer');
  act(() => { view.result.current.handleSteer(submit()); });
  view.rerender({ selectedSession: session('b'), isLoading: true, addMessage });
  typeText(view, 'same steer');
  act(() => { view.result.current.handleSteer(submit()); });
  act(() => { view.result.current.resolveSteerResult('same steer', true, 'a'); });
  assert.equal(view.result.current.queuedDrafts.length, 1, 'B still awaits its own acknowledgement');
  assert.equal(view.result.current.queuedDrafts[0].pendingSteer, true);
  assert.equal(readQueuedMessages('a').length, 0, 'accepted steering is removed from A storage');
  assert.deepEqual(echoed, [], 'A steering must never echo into B');
  act(() => { view.result.current.resolveSteerResult('same steer', true, 'b'); });
  assert.equal(view.result.current.queuedDrafts.length, 0);
  assert.equal(echoed.length, 1);
});

test('Enter queues while Steer sends a live request and a refusal is visible', async () => {
  const sent: unknown[] = [];
  const echoed: unknown[] = [];
  const view = composer({ selectedSession: session('a'), isLoading: true,
    sendMessage: (message) => { sent.push(message); },
    addMessage: (message) => { echoed.push(message); } });
  typeText(view, 'ordinary next turn');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.deepEqual(sent, [], 'ordinary submit must not steer an active turn');
  typeText(view, 'change course now');
  act(() => { view.result.current.handleSteer(submit()); });
  const requestId = view.result.current.queuedDrafts[1]?.id;
  assert.ok(requestId);
  assert.deepEqual(sent, [{ type: 'chat.steer', sessionId: 'a', content: 'change course now', requestId }]);
  act(() => { view.result.current.resolveSteerResult('change course now', false, 'a', requestId); });
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['ordinary next turn', 'change course now']);
  assert.equal(view.result.current.queuedDrafts[1]?.pendingSteer, false);
  assert.ok(echoed.some((message) => (message as { isSystemNotice?: boolean }).isSystemNotice
    && /queued for the next turn/u.test(String((message as { content?: string }).content))));
});

test('a late steer acknowledgement cannot reopen a finished turn', () => {
  const processing: unknown[] = [];
  const onSessionProcessing = (...args: unknown[]) => { processing.push(args); };
  const view = composer({ selectedSession: session('a'), isLoading: true, onSessionProcessing });
  typeText(view, 'change course');
  act(() => { view.result.current.handleSteer(submit()); });
  view.rerender({ selectedSession: session('a'), isLoading: false, onSessionProcessing });
  act(() => { view.result.current.resolveSteerResult('change course', true, 'a'); });
  assert.deepEqual(processing, []);
  assert.deepEqual(view.result.current.queuedDrafts, []);
});

test('a rejected background steer stays queued in its own session', () => {
  const view = composer({ selectedSession: session('a'), isLoading: true });
  typeText(view, 'keep for A');
  act(() => { view.result.current.handleSteer(submit()); });
  view.rerender({ selectedSession: session('b'), isLoading: true });
  act(() => { view.result.current.resolveSteerResult('keep for A', false, 'a'); });
  assert.deepEqual(view.result.current.queuedDrafts, []);
  assert.equal(readQueuedMessages('a')[0]?.content, 'keep for A');
});

test('returning to an awaiting steer does not turn it into an ordinary queued send', () => {
  const view = composer({ selectedSession: session('a'), isLoading: true });
  typeText(view, 'wait for acknowledgement');
  act(() => { view.result.current.handleSteer(submit()); });
  view.rerender({ selectedSession: session('b'), isLoading: true });
  view.rerender({ selectedSession: session('a'), isLoading: true });
  assert.equal(view.result.current.queuedDrafts[0]?.pendingSteer, true);
});

test('accepting a background steer preserves an ordinary queued message with the same text', () => {
  writeQueuedMessages('a', [{ content: 'repeat this' }]);
  const view = composer({ selectedSession: session('a'), isLoading: true });
  typeText(view, 'repeat this');
  act(() => { view.result.current.handleSteer(submit()); });
  view.rerender({ selectedSession: session('b'), isLoading: true });
  act(() => { view.result.current.resolveSteerResult('repeat this', true, 'a'); });
  assert.deepEqual(readQueuedMessages('a'), [{ content: 'repeat this' }]);
});

test('steering confirmation arriving after five seconds still retires the queued draft', { timeout: 10_000 }, async () => {
  const sent: unknown[] = [];
  const sendMessage = (message: unknown) => { sent.push(message); };
  const view = composer({ selectedSession: session('a'), isLoading: true, sendMessage });
  typeText(view, 'slow steering reply');
  act(() => view.result.current.handleSteer(submit()));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5_100)); });
  act(() => view.result.current.resolveSteerResult('slow steering reply', true, 'a'));
  assert.deepEqual(view.result.current.queuedDrafts, [], 'a timeout cannot turn uncertainty into rejection');
  assert.equal(readQueuedMessages('a').length, 0);
  assert.equal(sent.length, 1);
});

test('remounting preserves the pending status of an unresolved steer', () => {
  const view = composer({ selectedSession: session('a'), isLoading: true });
  typeText(view, 'await acceptance');
  act(() => view.result.current.handleSteer(submit()));
  view.unmount();
  const reopened = composer({ selectedSession: session('a'), isLoading: true });
  assert.equal(reopened.result.current.queuedDrafts[0]?.pendingSteer, true);
});

test('switching sessions during image upload cannot send or clear the next composer', async () => {
  const originalFetch = globalThis.fetch;
  let resolveUpload!: (response: Response) => void;
  globalThis.fetch = async (url) => String(url).endsWith('/images')
    ? new Promise<Response>((resolve) => { resolveUpload = resolve; })
    : new Response('[]');
  try {
    const sent: unknown[] = [];
    const messages: unknown[] = [];
    const shared = { sendMessage: (message: unknown) => { sent.push(message); }, addMessage: (message: unknown) => { messages.push(message); } };
    const view = composer({ selectedSession: session('a'), ...shared });
    typeText(view, 'with image');
    act(() => view.result.current.setAttachedImages([new File(['image'], 'a.png', { type: 'image/png' })]));
    let submitting!: Promise<void>;
    act(() => { submitting = view.result.current.handleSubmit(submit()); });
    view.rerender({ selectedSession: session('b'), ...shared });
    typeText(view, 'new draft for B');
    await act(async () => {
      resolveUpload(new Response(JSON.stringify({ images: [{ path: 'uploaded.png' }] })));
      await submitting;
    });
    assert.equal(view.result.current.input, 'new draft for B');
    assert.equal(localStorage.getItem(draftInputKey('proj-1', 'a')), 'with image');
    assert.deepEqual(messages, []);
    assert.deepEqual(sent, [], 'a submission left before dispatch stays an unsent draft');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('two submits before upload finishes allocate and send only one turn', async () => {
  const sent: unknown[] = [];
  const view = composer({ selectedSession: session('a'), sendMessage: (message) => { sent.push(message); } });
  typeText(view, 'send once');
  await act(async () => {
    await Promise.all([view.result.current.handleSubmit(submit()), view.result.current.handleSubmit(submit())]);
  });
  assert.equal(sent.length, 1);
});

test('image attachments follow their draft when switching between conversations', () => {
  const first = new File(['a'], 'a.png', { type: 'image/png' });
  const second = new File(['b'], 'b.png', { type: 'image/png' });
  const view = composer({ selectedSession: session('a') });
  act(() => view.result.current.setAttachedImages([first]));
  view.rerender({ selectedSession: session('b') });
  assert.deepEqual(view.result.current.attachedImages, []);
  act(() => view.result.current.setAttachedImages([second]));
  view.rerender({ selectedSession: session('a') });
  assert.deepEqual(view.result.current.attachedImages, [first]);
});

test('/retry typed while Stop is settling runs as soon as the turn ends', async () => {
  // The click on Stop ends the turn as far as the user is concerned. Queued
  // behind the queue Stop keeps closed, /retry would never leave at all.
  let retried = 0;
  const view = composer({
    selectedSession: session('a'),
    currentSessionId: 'a',
    isLoading: true,
    canAbortSession: true,
    onRetryLastTurn: () => { retried += 1; },
  });

  act(() => view.result.current.handleAbortSession());
  typeText(view, '/retry');
  await act(async () => { await view.result.current.handleSubmit(submit()); });

  assert.equal(retried, 0, 'the stop has not finished, so nothing is sent yet');
  assert.deepEqual(view.result.current.queuedDrafts, [], 'the command is not buried in the send queue');
  assert.equal(view.result.current.input, '', 'the command leaves the composer as any command does');

  view.rerender({
    selectedSession: session('a'), currentSessionId: 'a', canAbortSession: true,
    isLoading: false, onRetryLastTurn: () => { retried += 1; },
  });

  await waitFor(() => assert.equal(retried, 1, 'the retry runs once the stopped turn has ended'));
});

test('/retry during a live turn reaches the retry path instead of the queue', async () => {
  let retried = 0;
  const view = composer({
    selectedSession: session('a'),
    currentSessionId: 'a',
    isLoading: true,
    canAbortSession: true,
    onRetryLastTurn: () => { retried += 1; },
  });

  typeText(view, '/retry');
  await act(async () => { await view.result.current.handleSubmit(submit()); });

  // The retry itself reports why it is waiting; the command never becomes a
  // queued draft that a later Stop would strand.
  assert.equal(retried, 1);
  assert.deepEqual(view.result.current.queuedDrafts, []);
});

test('a disconnected send retains the draft and never reports an unsent user turn', async () => {
  const messages: Array<{ type: string }> = [];
  const view = composer({ selectedSession: session('a'), sendMessage: () => false, addMessage: (message) => { messages.push(message as { type: string }); } });
  typeText(view, 'keep while offline');
  await act(async () => view.result.current.handleSubmit(submit()));
  assert.equal(view.result.current.input, 'keep while offline');
  assert.equal(localStorage.getItem(draftInputKey('proj-1', 'a')), 'keep while offline');
  assert.equal(messages.some((message) => message.type === 'user'), false);
  assert.equal(messages.some((message) => message.type === 'error'), true);
});

test('a disconnected permission decision keeps its pending request visible', () => {
  let removals = 0;
  const view = composer({ selectedSession: session('a'), sendMessage: () => false, setPendingPermissionRequests: () => { removals += 1; } });
  act(() => view.result.current.handlePermissionDecision('request-a', { allow: true }));
  assert.equal(removals, 0);
});

test('a quick chat is established under its disposable project, not the selected workspace', async () => {
  const originalFetch = globalThis.fetch;
  const quickProject: Project = {
    projectId: 'quick-project-1',
    displayName: 'gajae-quick-chat',
    fullPath: '/workspace/gajae-quick-chat/quick-1',
    origin: 'auto',
  };
  globalThis.fetch = (async (input, init = {}) => {
    if (String(input).endsWith('/api/providers/quick-chat-sessions') && init.method === 'POST') {
      return Response.json({ data: { sessionId: 'quick-1', project: quickProject } });
    }
    return Response.json([]);
  }) as typeof globalThis.fetch;
  try {
    const established: Array<{ id: string; projectId: string; quickChat?: boolean }> = [];
    const sent: Array<{ sessionId?: string }> = [];
    useQuickChatStore.getState().start('proj-1', 'session-a');
    const view = composer({
      currentSessionId: 'session-a',
      onSessionEstablished: (id, context) => { established.push({ id, projectId: context.project.projectId, quickChat: context.quickChat }); },
      sendMessage: (message) => { sent.push(message as { sessionId?: string }); },
    });
    typeText(view, 'a quick question');
    await act(async () => { await view.result.current.handleSubmit(submit()); });

    assert.deepEqual(established, [{ id: 'quick-1', projectId: 'quick-project-1', quickChat: true }]);
    assert.equal(sent[0]?.sessionId, 'quick-1');
    assert.equal(useQuickChatStore.getState().quickChat?.projectId, 'proj-1', 'the launch workspace is still the quick chat origin');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a late session allocation cannot establish or send after the viewer leaves its project', async () => {
  const originalFetch = globalThis.fetch;
  let resolveAllocation: ((response: Response) => void) | undefined;
  globalThis.fetch = async (url) => String(url).endsWith('/api/providers/sessions')
    ? new Promise<Response>((resolve) => { resolveAllocation = resolve; })
    : new Response(JSON.stringify(String(url).includes('/resolve-target?') ? { data: { isWorkspace: false } } : []));
  try {
    const established: string[] = [];
    const sent: unknown[] = [];
    const view = composer({ onSessionEstablished: (id) => { established.push(id); }, sendMessage: (message) => { sent.push(message); } });
    typeText(view, 'create in A');
    let pending!: Promise<void>;
    act(() => { pending = view.result.current.handleSubmit(submit()); });
    await waitFor(() => assert.ok(resolveAllocation));
    view.rerender({ selectedProject: { ...project, projectId: 'project-b' }, selectedSession: session('b') });
    typeText(view, 'keep B');
    await act(async () => {
      resolveAllocation!(new Response(JSON.stringify({ data: { sessionId: 'late-a' } })));
      await pending;
    });
    assert.equal(view.result.current.input, 'keep B');
    assert.deepEqual(established, []);
    assert.deepEqual(sent, []);
  } finally { globalThis.fetch = originalFetch; }
});

test('a failed upload after unmount cannot report into a replacement chat', async () => {
  const originalFetch = globalThis.fetch;
  let rejectUpload!: (error: Error) => void;
  globalThis.fetch = async (url) => String(url).endsWith('/images')
    ? new Promise<Response>((_resolve, reject) => { rejectUpload = reject; }) : new Response('[]');
  try {
    const messages: unknown[] = [];
    const view = composer({ selectedSession: session('a'), addMessage: (message) => { messages.push(message); } });
    typeText(view, 'with image');
    act(() => view.result.current.setAttachedImages([new File(['a'], 'a.png', { type: 'image/png' })]));
    let pending!: Promise<void>;
    act(() => { pending = view.result.current.handleSubmit(submit()); });
    view.unmount();
    await act(async () => { rejectUpload(new Error('network ended')); await pending; });
    assert.deepEqual(messages, []);
    assert.equal(localStorage.getItem(draftInputKey('proj-1', 'a')), 'with image');
  } finally { globalThis.fetch = originalFetch; }
});

test('queued steering targets the running session once and preserves the composer on rejection', async () => {
  const sent: unknown[] = [];
  const view = composer({ currentSessionId: 'quick', isLoading: true, canAbortSession: true, sendMessage: message => { sent.push(message); } });
  typeText(view, 'queued direction');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  await waitFor(() => assert.equal(view.result.current.queuedDrafts[0]?.handingOff, false));
  const id = view.result.current.queuedDrafts[0].id;
  assert.ok(id);
  typeText(view, 'unrelated input');
  act(() => {
    view.result.current.handleSteer(submit(), id);
    view.result.current.handleSteer(submit(), id);
  });
  const [pending] = view.result.current.queuedDrafts;
  assert.ok(pending.pendingSteer);
  assert.notEqual(pending.id, id);
  assert.deepEqual(sent, [{ type: 'chat.steer', sessionId: 'quick', content: 'queued direction', requestId: pending.id }]);
  act(() => view.result.current.resolveSteerResult(pending.content, false, 'quick', pending.id));
  assert.equal(view.result.current.queuedDrafts.length, 1);
  assert.equal(view.result.current.queuedDrafts[0].pendingSteer, false);
  assert.equal(view.result.current.input, 'unrelated input');
  act(() => view.result.current.handleAbortSession());
  assert.deepEqual(sent[1], { type: 'chat.abort', sessionId: 'quick' });
});

test('out-of-order and duplicate steering replies settle only the matching request ID', () => {
  const view = composer({ selectedSession: session('a'), isLoading: true });
  typeText(view, 'same steer');
  act(() => { view.result.current.handleSteer(submit()); });
  typeText(view, 'same steer');
  act(() => { view.result.current.handleSteer(submit()); });
  const [first, second] = view.result.current.queuedDrafts;
  assert.ok(first?.id && second?.id && first.id !== second.id);
  act(() => { view.result.current.resolveSteerResult('same steer', true, 'a', second.id); });
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.id), [first.id]);
  act(() => { view.result.current.resolveSteerResult('same steer', true, 'a', second.id); });
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.id), [first.id]);
  act(() => { view.result.current.resolveSteerResult('same steer', false, 'a', first.id); });
  assert.equal(view.result.current.queuedDrafts[0]?.id, first.id);
  assert.equal(view.result.current.queuedDrafts[0]?.pendingSteer, false);
});

test('Enter continues numbered drafts instead of sending and a blank item exits the list', () => {
  const sent: unknown[] = [];
  const view = composer({ selectedSession: session('numbered'), sendMessage: (message) => { sent.push(message); } });
  const textarea = document.createElement('textarea');
  const enter = (shiftKey = false) => {
    textarea.value = view.result.current.input;
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    let prevented = false;
    act(() => view.result.current.handleKeyDown({
      key: 'Enter', shiftKey, ctrlKey: false, metaKey: false, altKey: false,
      currentTarget: textarea, nativeEvent: { isComposing: false },
      preventDefault: () => { prevented = true; },
    } as never));
    assert.equal(prevented, true);
  };
  typeText(view, '1.');
  enter();
  assert.equal(view.result.current.input, '1.\n2. ');
  typeText(view, '1. First');
  enter();
  assert.equal(view.result.current.input, '1. First\n2. ');
  typeText(view, '1. First\n2. Second');
  enter(true);
  assert.equal(view.result.current.input, '1. First\n2. Second\n3. ');
  enter();
  assert.equal(view.result.current.input, '1. First\n2. Second\n');
  assert.deepEqual(sent, []);
});

test('Enter on a touch device starts a new line instead of sending', () => {
  const originalMatchMedia = window.matchMedia;
  const originalWidth = window.innerWidth;
  window.innerWidth = 1024;
  window.matchMedia = ((query: string) => ({
    matches: query === '(pointer: coarse)', media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  try {
    const sent: unknown[] = [];
    const view = composer({ selectedSession: session('touch'), sendMessage: (message) => { sent.push(message); } });
    typeText(view, 'first line');
    const textarea = document.createElement('textarea');
    textarea.value = 'first line';
    let prevented = false;
    act(() => view.result.current.handleKeyDown({
      key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
      currentTarget: textarea, nativeEvent: { isComposing: false },
      preventDefault: () => { prevented = true; },
    } as never));
    assert.equal(prevented, false, 'the browser keeps its newline default');
    assert.deepEqual(sent, []);
    assert.equal(view.result.current.input, 'first line');
  } finally {
    window.matchMedia = originalMatchMedia;
    window.innerWidth = originalWidth;
  }
});

test('unsent tabs keep independent composer text and attachments before a session exists', () => {
  const view = composer({ draftTabId: 'draft-tab:first' });
  const attachment = new File(['image'], 'draft.png', { type: 'image/png' });
  act(() => { view.result.current.setInput('first unsent prompt'); view.result.current.setAttachedImages([attachment]); });
  view.rerender({ draftTabId: 'draft-tab:second' });
  assert.equal(view.result.current.input, '');
  assert.equal(view.result.current.attachedImages.length, 0);
  act(() => { view.result.current.setInput('second unsent prompt'); });
  view.rerender({ selectedSession: session('running-session') });
  assert.equal(view.result.current.input, '');
  view.rerender({ draftTabId: 'draft-tab:first' });
  assert.equal(view.result.current.input, 'first unsent prompt');
  assert.equal(view.result.current.attachedImages[0]?.name, 'draft.png');
  view.rerender({ draftTabId: 'draft-tab:second' });
  assert.equal(view.result.current.input, 'second unsent prompt');
  assert.equal(localStorage.getItem(draftInputKey('proj-1')), null);
});


test('app commands and local notices bypass the active turn queue', async () => {
  const sent: unknown[] = [];
  const added: unknown[] = [];
  let settings = 0;
  const view = composer({ selectedSession: session('a'), isLoading: true,
    sendMessage: (message) => { sent.push(message); },
    addMessage: (message) => { added.push(message); },
    onShowSettings: () => { settings += 1; } });
  typeText(view, 'normal follow-up');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  for (const text of ['/settings', '/cost', '/help']) {
    typeText(view, text);
    await act(async () => { await view.result.current.handleSubmit(submit()); });
    assert.equal(view.result.current.input, '', text);
  }
  assert.equal(settings, 1);
  assert.equal(view.result.current.commandModalPayload?.kind, 'cost');
  assert.ok(added.some((message) => /not available in the app/u.test((message as { content?: string }).content ?? '')));
  assert.deepEqual(sent, []);
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['normal follow-up']);
});

test('busy runtime slash commands remain in the composer instead of the send queue', async () => {
  const sent: unknown[] = [];
  const added: unknown[] = [];
  const view = composer({ selectedSession: session('a'), isLoading: true,
    sendMessage: (message) => { sent.push(message); },
    addMessage: (message) => { added.push(message); } });
  for (const text of ['/compact', '/model other-model', '/skill:review', '/some-future-command', '/move /workspace/other']) {
    typeText(view, text);
    await act(async () => { await view.result.current.handleSubmit(submit()); });
    assert.equal(view.result.current.input, text);
    assert.equal(view.result.current.queuedDrafts.length, 0);
    assert.equal(sent.length, 0);
  }
  assert.equal(added.filter((message) => (message as { type?: string }).type === 'system').length, 5);
  view.rerender({ selectedSession: session('a'), isLoading: false, sendMessage: (message) => { sent.push(message); } });
  typeText(view, '/compact');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.equal(sent.length, 1);
  assert.equal((sent[0] as { content: string }).content, '/compact');
});


test('large pasted text stays separate, survives session switching and sends in full', async () => {
  const sent: unknown[] = [];
  const view = composer({ selectedSession: session('a'), sendMessage: (message) => { sent.push(message); } });
  const long = Array.from({ length: 20 }, (_, index) => 'log line ' + index).join('\n');
  typeText(view, 'Explain these logs');
  let prevented = false;
  act(() => view.result.current.handlePaste({ preventDefault() { prevented = true; }, clipboardData: { items: [], files: [], getData: () => long } } as never));
  assert.equal(prevented, true);
  assert.equal(view.result.current.input, 'Explain these logs');
  assert.equal(view.result.current.pastedTextBlocks[0]?.text, long);
  view.rerender({ selectedSession: session('b') });
  assert.equal(view.result.current.pastedTextBlocks.length, 0);
  view.rerender({ selectedSession: session('a'), sendMessage: (message) => { sent.push(message); } });
  assert.equal(view.result.current.pastedTextBlocks[0]?.text, long);
  const block = view.result.current.pastedTextBlocks[0];
  act(() => view.result.current.updatePastedText(block.id, long + '\nlast line'));
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.equal((sent[0] as { content: string }).content, 'Explain these logs\n\n' + long + '\nlast line');
  assert.equal(view.result.current.pastedTextBlocks.length, 0);
});

test('short paste stays native and paste-only drafts queue without losing content', async () => {
  const view = composer({ selectedSession: session('a'), isLoading: true });
  let prevented = false;
  const paste = (text: string) => act(() => view.result.current.handlePaste({ preventDefault() { prevented = true; }, clipboardData: { items: [], files: [], getData: () => text } } as never));
  paste('short');
  assert.equal(prevented, false);
  const long = 'x'.repeat(1100);
  paste(long);
  assert.equal(view.result.current.input, '');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  assert.equal(view.result.current.queuedDrafts[0]?.content, long);
  assert.equal(view.result.current.pastedTextBlocks.length, 0);
});

test('provider logout opens the provider dialog instead of sending a runtime turn, even while busy', async () => {
  const sent: unknown[] = [];
  const providers: Array<string | undefined> = [];
  const view = composer({ selectedSession: session('a'), isLoading: true,
    sendMessage: (message) => { sent.push(message); },
    onLogout: (provider) => { providers.push(provider); } });
  for (const text of ['/logout', '/logout openai-codex']) {
    typeText(view, text);
    await act(async () => { await view.result.current.handleSubmit(submit()); });
  }
  assert.deepEqual(providers, [undefined, 'openai-codex']);
  assert.deepEqual(sent, []);
  assert.equal(view.result.current.queuedDrafts.length, 0);
});


test('queue remains queued while the visible session is disconnected and sends on reconnect', async () => {
  const sent: unknown[] = [];
  const socket = Object.assign(new EventTarget(), { readyState: WebSocket.CONNECTING }) as WebSocket;
  const sendMessage = (message: unknown) => { if (socket.readyState !== WebSocket.OPEN) return false; sent.push(message); return true; };
  const props = { selectedSession: session('a'), ws: socket, sendMessage };
  const view = composer({ ...props, isLoading: true });
  typeText(view, 'follow up after this run');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  view.rerender({ ...props, isLoading: false });
  assert.equal(view.result.current.queuedDrafts.length, 1);
  assert.equal(view.result.current.input, '');
  Object.defineProperty(socket, 'readyState', { value: WebSocket.OPEN });
  act(() => socket.dispatchEvent(new Event('open')));
  await waitFor(() => assert.equal(sent.length, 1));
  assert.equal(view.result.current.queuedDrafts.length, 0);
});

test('returning to an idle session rechecks its waiting queue', { timeout: 10_000 }, async () => {
  const sent: unknown[] = [];
  const sendMessage = (message: unknown) => { sent.push(message); };
  const view = composer({ selectedSession: session('a'), isLoading: true, sendMessage });
  typeText(view, 'follow-up in A');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  view.rerender({ selectedSession: session('b'), isLoading: false, sendMessage });
  view.rerender({ selectedSession: session('a'), isLoading: false, sendMessage });
  await waitFor(() => assert.equal(sent.length, 1), { timeout: 3000 });
  assert.equal((sent[0] as {sessionId: string}).sessionId, 'a');
  assert.deepEqual(view.result.current.queuedDrafts, []);
});

test('a refused queue send preserves the original queued item rather than replacing the input', async () => {
  const view = composer({ selectedSession: session('a'), isLoading: true, sendMessage: () => false });
  typeText(view, 'retain this message');
  await act(async () => { await view.result.current.handleSubmit(submit()); });
  const id = view.result.current.queuedDrafts[0].id;
  view.rerender({ selectedSession: session('a'), isLoading: false, sendMessage: () => false });
  await waitFor(() => assert.equal(view.result.current.queuedDrafts[0]?.requiresReview, true));
  assert.equal(view.result.current.queuedDrafts[0].id, id);
  assert.equal(view.result.current.queuedDrafts[0].content, 'retain this message');
  assert.equal(view.result.current.input, '');
});

test('a Chat draft allocates only on send and ignores coding worktree preferences', async () => {
  const originalFetch = globalThis.fetch;
  const chatProject: Project = { projectId: 'chat', displayName: 'Chat', fullPath: '/workspace/gajae-conversations-v1', conversationMode: 'chat', origin: 'explicit' };
  const requests: string[] = [];
  globalThis.fetch = (async (input, init = {}) => {
    requests.push(`${init.method ?? 'GET'} ${input}`);
    if (String(input).endsWith('/chat-sessions')) return Response.json({ data: { sessionId: 'chat-first-send', project: chatProject } });
    return Response.json([]);
  }) as typeof fetch;
  try {
    const sent: Array<{ sessionId?: string }> = [];
    const view = composer({ selectedProject: chatProject, draftTabId: 'draft-tab:chat', sendMessage: message => { sent.push(message as { sessionId?: string }); } });
    act(() => view.result.current.setUseWorktree(true));
    typeText(view, 'Hello');
    assert.ok(!requests.some(request => request.startsWith('POST')));
    await act(async () => { await view.result.current.handleSubmit(submit()); });
    assert.equal(sent[0]?.sessionId, 'chat-first-send');
    assert.deepEqual(requests.filter(request => request.startsWith('POST')), ['POST /api/providers/chat-sessions']);
    assert.ok(!requests.some(request => request.includes('resolve-target')));
  } finally { globalThis.fetch = originalFetch; }
});

test('a late shell command result cannot appear in another conversation', async () => {
  const originalFetch = globalThis.fetch;
  let resolve!: (response: Response) => void;
  const messages: Array<{ content?: string }> = [];
  globalThis.fetch = (async input => String(input) === '/api/shell/run'
    ? new Promise<Response>(done => { resolve = done; }) : Response.json([])) as typeof fetch;
  try {
    const view = composer({ selectedSession: session('shell-owner'), addMessage: message => { messages.push(message); } });
    typeText(view, '/run diagnostic');
    await act(async () => { await view.result.current.handleSubmit(submit()); });
    view.rerender({ selectedSession: session('other-conversation'), addMessage: message => { messages.push(message); } });
    await act(async () => { resolve(Response.json({ data: { output: 'late shell output', exitCode: 0, durationMs: 1 } })); });
    assert.ok(!messages.some(message => message.content?.includes('late shell output')));
  } finally { globalThis.fetch = originalFetch; }
});

test('speech inserts at the clicked selection and a later click redirects subsequent words', () => {
  const view = composer({ selectedSession: session('voice-caret') });
  const textarea = document.createElement('textarea');
  view.result.current.textareaRef.current = textarea;
  act(() => view.result.current.setInput('first last'));
  textarea.value = 'first last'; textarea.setSelectionRange(6, 6);
  act(() => view.result.current.handleVoiceStart());
  act(() => view.result.current.handleVoicePartial('middle'));
  assert.equal(view.result.current.input, 'first middle last');
  textarea.value = view.result.current.input; textarea.setSelectionRange(0, 0);
  act(() => view.result.current.handleTextareaClick({ currentTarget: textarea } as never));
  act(() => view.result.current.handleVoicePartial('middle hello'));
  assert.equal(view.result.current.input, 'hello first middle last');
  act(() => view.result.current.handleVoiceTranscript('middle hello'));
  assert.equal(view.result.current.input, 'hello first middle last');
});


for (const streaming of [false, true]) {
  test(`dictation keeps the caret after inserted words in the middle (${streaming ? 'streaming final' : 'upload final'})`, () => {
    let current!: ReturnType<typeof useChatComposerState>;
    function ControlledComposer() {
      current = useChatComposerState({ ...baseArgs, selectedSession: session('voice-final-caret') });
      return <textarea aria-label="Dictation draft" ref={current.textareaRef} value={current.input} onChange={current.handleInputChange} onClick={current.handleTextareaClick} />;
    }
    const view = render(<ControlledComposer />);
    const textarea = view.getByRole('textbox', { name: 'Dictation draft' }) as HTMLTextAreaElement;
    act(() => current.setInput('before OLD after'));
    textarea.focus();
    textarea.setSelectionRange(7, 10);
    act(() => current.handleVoiceStart());
    if (streaming) act(() => current.handleVoicePartial('new'));
    act(() => current.handleVoiceTranscript('new words'));
    assert.equal(textarea.value, 'before new words after');
    assert.equal(textarea.selectionStart, 'before new words'.length);
    assert.equal(textarea.selectionEnd, textarea.selectionStart);
    assert.equal(document.activeElement, textarea);
    const typed = textarea.value.slice(0, textarea.selectionStart) + '!' + textarea.value.slice(textarea.selectionEnd);
    fireEvent.change(textarea, { target: { value: typed, selectionStart: 17, selectionEnd: 17 } });
    assert.equal(current.input, 'before new words! after');
  });
}

test('a click after the last partial remains the caret when the final transcript is unchanged', () => {
  let current!: ReturnType<typeof useChatComposerState>;
  function ControlledComposer() {
    current = useChatComposerState({ ...baseArgs, selectedSession: session('voice-final-click') });
    return <textarea aria-label="Dictation draft" ref={current.textareaRef} value={current.input} onChange={current.handleInputChange} onClick={current.handleTextareaClick} />;
  }
  const view = render(<ControlledComposer />);
  const textarea = view.getByRole('textbox', { name: 'Dictation draft' }) as HTMLTextAreaElement;
  act(() => current.setInput('first last'));
  textarea.focus(); textarea.setSelectionRange(6, 6);
  act(() => current.handleVoiceStart());
  act(() => current.handleVoicePartial('middle'));
  textarea.setSelectionRange(2, 2);
  fireEvent.click(textarea);
  act(() => current.handleVoiceTranscript('middle'));
  assert.equal(textarea.value, 'first middle last');
  assert.equal(textarea.selectionStart, 2);
  assert.equal(textarea.selectionEnd, 2);
  textarea.setSelectionRange(4, 4);
  fireEvent.click(textarea);
  act(() => current.setUseWorktree(true));
  assert.equal(textarea.selectionStart, 4, 'later renders must not reapply the dictation caret');
});

test('keyboard send can wait for dictation finalization without submitting the unfinished draft', () => {
  const sent: unknown[] = []; let finalized = 0;
  const view = composer({ selectedSession: session('dictation'), sendMessage: message => { sent.push(message); } });
  typeText(view, 'unfinished spoken draft');
  const textarea = document.createElement('textarea'); textarea.value = view.result.current.input;
  act(() => view.result.current.handleKeyDown({ key: 'Enter', shiftKey: false, ctrlKey: true, metaKey: false, altKey: false,
    currentTarget: textarea, nativeEvent: { isComposing: false }, preventDefault() {},
  } as never, () => { finalized++; return true; }));
  assert.equal(finalized, 1);
  assert.equal(sent.length, 0);
  assert.equal(view.result.current.input, 'unfinished spoken draft');
});

test('a pending steer whose acknowledgement was missed leaves the queue once it appears in the transcript', async () => {
  const older = new Date(Date.now() - 60_000);
  const view = composer({
    selectedSession: session('a'),
    isLoading: true,
    chatMessages: [{ type: 'user', content: 'Ok I was able to download the map I think', timestamp: older }],
  });
  typeText(view, 'Ok I was able to download the map I think');
  act(() => { view.result.current.handleSteer(submit()); });
  assert.equal(view.result.current.queuedDrafts.length, 1);
  assert.equal(view.result.current.queuedDrafts[0]?.pendingSteer, true);

  // An older identical user message before steeredAt must not prematurely settle the new steer.
  view.rerender({
    selectedSession: session('a'),
    isLoading: false,
    chatMessages: [{ type: 'user', content: 'Ok I was able to download the map I think', timestamp: older }],
  });
  assert.equal(view.result.current.queuedDrafts.length, 1);

  // Once the steered message itself appears in the transcript, the stuck card is retired.
  view.rerender({
    selectedSession: session('a'),
    isLoading: false,
    chatMessages: [
      { type: 'user', content: 'Ok I was able to download the map I think', timestamp: older },
      { type: 'user', content: 'Ok I was able to download the map I think', timestamp: new Date() },
    ],
  });
  await waitFor(() => assert.equal(view.result.current.queuedDrafts.length, 0));
  assert.deepEqual(readQueuedMessages('a'), []);
});

test('losing the scheduling response retries the same request on reconnect, never chat.send', async () => {
  const originalFetch = globalThis.fetch;
  const ids: string[] = [];
  const sent: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes('/api/chat-schedules')) return new Response('[]');
    const { requestId } = JSON.parse(String(init?.body));
    ids.push(requestId);
    if (ids.length === 1) throw new TypeError('lost reply');
    return new Response(JSON.stringify({ id: requestId }));
  }) as typeof fetch;
  try {
    const args = { selectedSession: session('a'), sendMessage: (message: unknown) => { sent.push(message); } };
    const view = composer({ ...args, isLoading: true });
    typeText(view, 'once only');
    await act(async () => { await view.result.current.handleSubmit(submit()); });
    view.rerender({ ...args, isLoading: false });
    await act(async () => { window.dispatchEvent(new Event('gajae:queue-retry')); });
    await waitFor(() => assert.equal(view.result.current.queuedDrafts.length, 0));
    assert.equal(ids.length, 2);
    assert.ok(ids[0] && ids[0] === ids[1]);
    assert.deepEqual(sent, []);
  } finally { globalThis.fetch = originalFetch; }
});

test('a follow-up syncing to the server is not double-sent locally if the turn finishes mid-request', async () => {
  const originalFetch = globalThis.fetch;
  let resolveSchedule!: (response: Response) => void;
  const sent: unknown[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    if (String(input).includes('/api/chat-schedules')) {
      return new Promise<Response>((resolve) => { resolveSchedule = resolve; });
    }
    return Promise.resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
  }) as typeof fetch;
  try {
    const view = composer({ selectedSession: session('a'), isLoading: true, sendMessage: (message) => { sent.push(message); } });
    typeText(view, 'wait for server sync');
    await act(async () => { await view.result.current.handleSubmit(submit()); });
    assert.equal(view.result.current.queuedDrafts.length, 1);

    view.rerender({ selectedSession: session('a'), isLoading: false, sendMessage: (message) => { sent.push(message); } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(sent.length, 0, 'local flush waits while server queue sync is in flight');

    await act(async () => {
      resolveSchedule(new Response(JSON.stringify({ id: 'sched-1' }), { status: 201 }));
    });
    await waitFor(() => assert.equal(view.result.current.queuedDrafts.length, 0));
    assert.equal(sent.length, 0, 'accepted server schedule is not duplicated by local chat.send');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('measuring a shrinking draft holds the height around the textarea', () => {
  const view = composer({ selectedSession: session('session-a') });
  const wrapper = document.createElement('div');
  const textarea = wrapper.appendChild(document.createElement('textarea'));
  document.body.append(wrapper);
  let heldWhileMeasuring = '';
  Object.defineProperty(wrapper, 'offsetHeight', { value: 96 });
  Object.defineProperty(textarea, 'scrollHeight', { get: () => { heldWhileMeasuring = wrapper.style.minHeight; return 48; } });

  act(() => { view.result.current.handleTextareaInput({ currentTarget: textarea } as unknown as FormEvent<HTMLTextAreaElement>); });

  assert.equal(heldWhileMeasuring, '96px');
  assert.equal(wrapper.style.minHeight, '');
  assert.equal(textarea.style.height, '48px');
  wrapper.remove();
});
