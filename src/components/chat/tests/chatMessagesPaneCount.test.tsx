import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import '../../../i18n/config';
import type { NormalizedMessage } from '../../../stores/useSessionStore';
import { normalizedToChatMessages } from '../hooks/useChatMessages';
import type { ChatMessage } from '../types/types';
import ChatMessagesPane from '../view/ChatMessagesPane';

function renderCount(loaded: number, persistedTotal: number, extra: Partial<ComponentProps<typeof ChatMessagesPane>> = {}) {
  const messages: ChatMessage[] = Array.from({ length: loaded }, (_, index) => ({
    type: 'assistant', content: `Message ${index}`, timestamp: new Date(index * 1000).toISOString(),
  }));
  const visibleMessages = messages.slice(-20);
  return renderToStaticMarkup(createElement(ChatMessagesPane, {
    scrollContainerRef: { current: null }, attachScrollContainer() {}, onWheel() {}, onTouchMove() {},
    isLoadingSessionMessages: false, chatMessages: messages,
    selectedSession: { id: 'session', provider: 'gjc' }, currentSessionId: 'session', provider: 'gjc',
    isLoadingMoreMessages: false, totalMessages: persistedTotal,
    visibleMessages,
    loadAllMessages() {}, allMessagesLoaded: false,
    isLoadingAllMessages: false, loadAllJustFinished: false, showLoadAllOverlay: true,
    createDiff: () => [], selectedProject: { projectId: 'project', fullPath: '/project', displayName: 'Project' },
    ...extra,
  }));
}

test('realtime rows beyond the persisted total do not show stale totals', () => {
  const html = renderCount(81, 64);
  assert.doesNotMatch(html, /Displaying 81 of|Loaded messages:|\(64\)|\(81\)|Scroll upward for more|Get earlier messages/);
  assert.match(html, /<button[^>]*>[\s\S]*?Get all messages[\s\S]*?<\/button>/);
});

test('a usable persisted total remains on the explicit load-all control only', () => {
  for (const total of [81, 100]) {
    const html = renderCount(81, total);
    assert.doesNotMatch(html, /Displaying|Scroll upward for more|Loaded messages:/);
    assert.match(html, new RegExp(`\\(${total}\\)`));
  }
});

test('an unknown persisted total does not add an idle pagination notice', () => {
  const html = renderCount(3, 0);
  assert.doesNotMatch(html, /Loaded messages:|Scroll upward for more| of 0 messages|\(0\)/);
});

test('loading and finished pagination retain their existing counter visibility', () => {
  const loading = renderCount(81, 64, { isLoadingMoreMessages: true });
  assert.match(loading, /Retrieving earlier messages/);
  assert.doesNotMatch(loading, /Loaded messages:|Scroll upward for more/);
  const finished = renderCount(81, 64, { allMessagesLoaded: true });
  assert.doesNotMatch(finished, /Loaded messages:|Scroll upward for more/);
});

test('locally hidden rows leave the floating pill as the only explicit control', () => {
  const idle = renderCount(81, 64, { showLoadAllOverlay: false });
  assert.doesNotMatch(idle, /Displaying the latest|Get earlier messages|Get all messages/);
  const pill = renderCount(81, 64, { showLoadAllOverlay: true });
  assert.doesNotMatch(pill, /Get earlier messages/);
  assert.match(pill, /Get all messages/);
});

test('only the failure that ends the transcript offers Retry', () => {
  const records: NormalizedMessage[] = [
    { kind: 'error', content: 'First failure.' },
    { kind: 'error', content: 'Second failure.' },
  ].map((message, index) => ({ id: `failure-${index}`, sessionId: 'session', provider: 'gjc', timestamp: '2026-09-07T00:00:00Z', ...message } as NormalizedMessage));
  const messages = normalizedToChatMessages(records);
  const html = renderCount(messages.length, records.length, {
    chatMessages: messages, visibleMessages: messages,
    allMessagesLoaded: true, showLoadAllOverlay: false, retryFailedTurn: () => {},
  });
  assert.match(html, /First failure\./);
  assert.match(html, /Second failure\./);
  assert.equal((html.match(/>Retry</g) ?? []).length, 1, 'one failure ends the transcript, so one control sends it again');

  const pending = renderCount(messages.length, records.length, {
    chatMessages: messages, visibleMessages: messages,
    allMessagesLoaded: true, showLoadAllOverlay: false, retryFailedTurn: () => {}, retryPending: true,
  });
  assert.doesNotMatch(pending, />Retry</, 'a retry already in flight takes no second click');
});

test('Retry renders at the bottom even when an error notice follows the failed message', () => {
  const records: NormalizedMessage[] = [
    { kind: 'error', content: 'First failure.' },
    { kind: 'system_notice', level: 'error', content: 'Final error notice.' },
  ].map((message, index) => ({ id: `failure-notice-${index}`, sessionId: 'session', provider: 'gjc', timestamp: '2026-09-07T00:00:00Z', ...message } as NormalizedMessage));
  const messages = normalizedToChatMessages(records);
  const html = renderCount(messages.length, records.length, {
    chatMessages: messages, visibleMessages: messages,
    allMessagesLoaded: true, showLoadAllOverlay: false, retryFailedTurn: () => {},
  });
  const lastErrorPos = html.indexOf('Final error notice.');
  const retryPos = html.indexOf('>Retry<');
  assert.ok(lastErrorPos !== -1 && retryPos > lastErrorPos, 'Retry must appear below the last error message');
});

test('all chat densities omit auto-approval rows while showing other notices and failures', () => {
  const records: NormalizedMessage[] = [
    { kind: 'system_notice', level: 'info', content: 'Auto-approved bash (bypass)' },
    { kind: 'system_notice', level: 'info', content: 'The provider reconnected.' },
    { kind: 'system_notice', level: 'warning', content: 'Permission approval is required.' },
    { kind: 'error', content: 'Tool execution denied.' },
  ].map((message, index) => ({ id: `notice-${index}`, sessionId: 'session', provider: 'gjc', timestamp: '2026-09-07T00:00:00Z', ...message } as NormalizedMessage));
  const messages = normalizedToChatMessages(records);
  for (const density of ['compact', 'balanced', 'detailed'] as const) {
    const html = renderCount(messages.length, records.length, {
      chatMessages: messages, visibleMessages: messages,
      allMessagesLoaded: true, showLoadAllOverlay: false, density,
    });
    assert.doesNotMatch(html, /Auto-approved/);
    assert.match(html, /The provider reconnected\./);
    assert.match(html, /Permission approval is required\./);
    assert.match(html, /Tool execution denied\./);
    assert.equal((html.match(/role="note"/g) ?? []).length, 3);
  }
});

test('a compact folded screenshot stays visible and a short transcript uses bottom alignment', () => {
  const messages: ChatMessage[] = [{ type: 'assistant', timestamp: '2026-09-07T00:00:00Z', isToolUse: true, toolId: 'shot', toolName: 'desktop_screenshot', toolResult: { images: [{ path: 'tool-preview.png', name: 'Agent screenshot' }] } }];
  const html = renderCount(1, 100, { chatMessages: messages, visibleMessages: messages, density: 'compact', isProcessing: true });
  assert.match(html, /Agent screenshot/);
  assert.match(html, /min-h-full flex-col justify-end/);
  assert.doesNotMatch(renderCount(1, 100, { chatMessages: messages, visibleMessages: messages, density: 'compact', showImagePreviews: false }), /Agent screenshot/);
});
