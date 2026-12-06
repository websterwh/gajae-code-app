import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import '../../../i18n/config';
import { useQuickChatStore } from '../../../stores/useQuickChatStore';
import SidebarContent from '../view/SidebarContent';
import { makeSidebarT, sidebarContentPropsFixture } from '../view/SidebarContent.testFixture';

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  useQuickChatStore.getState().clear();
  globalThis.fetch = originalFetch;
  localStorage.clear();
});

test('starting an ordinary conversation deletes the temporary one still on screen', async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    requests.push(`${init.method ?? 'GET'} ${typeof input === 'string' ? input : input.toString()}`);
    return Response.json({ success: true, data: { sessionId: 'quick-1', action: 'deleted', deletedFromDisk: true } });
  }) as typeof globalThis.fetch;

  const t = await makeSidebarT();
  const base = sidebarContentPropsFixture(t);
  // A temporary chat whose first turn already created its session.
  useQuickChatStore.getState().start('project-alpha', 'session-running');
  useQuickChatStore.getState().attachSession('project-alpha', 'quick-1');
  assert.ok(useQuickChatStore.getState().quickChat, 'the temporary chat is armed before it is left');
  localStorage.setItem('session-tabs-v1', JSON.stringify({ tabs: [
    { id: 'session-running', title: 'Running', project: 'Workspace', pinned: true },
    { id: 'quick-1', title: 'Quick chat', project: 'Temporary', pinned: false },
  ], closed: [] }));

  render(createElement(
    MemoryRouter,
    null,
    createElement(SidebarContent, { ...base, projectListProps: { ...base.projectListProps } }),
  ));

  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));

  await waitFor(() => {
    assert.ok(
      requests.some((request) => request.includes('/api/providers/sessions/quick-1?force=true&discardWorktree=true')),
      `expected a hard delete of the temporary session with its worktree, saw ${JSON.stringify(requests)}`,
    );
  });
  assert.equal(useQuickChatStore.getState().quickChat, null, 'the chip does not outlive the conversation');
  const stored = JSON.parse(localStorage.getItem('session-tabs-v1')!);
  assert.deepEqual(stored.tabs.map((tab: { id: string }) => tab.id), ['session-running']);
  assert.equal(stored.tabs[0].pinned, true);
  assert.ok(stored.closed.includes('quick-1'));
});

test('the quick chat chip reopens the disposable project even though the tree hides it', async () => {
  const t = await makeSidebarT();
  const base = sidebarContentPropsFixture(t);
  const opened: Array<{ sessionId: string; projectId: string }> = [];
  useQuickChatStore.getState().start('project-alpha', 'session-running');
  useQuickChatStore.getState().attachSession('project-alpha', 'quick-1', 'quick-project-1');

  render(createElement(
    MemoryRouter,
    null,
    createElement(SidebarContent, {
      ...base,
      projectListProps: {
        ...base.projectListProps,
        onSessionSelect: (session, projectId) => opened.push({ sessionId: session.id, projectId }),
      },
    }),
  ));

  fireEvent.click(screen.getByText('Quick chat'));

  assert.deepEqual(opened, [{ sessionId: 'quick-1', projectId: 'quick-project-1' }]);
});

test('Quick chat allocates its own workspace before opening the conversation', async () => {
  const t = await makeSidebarT();
  const base = sidebarContentPropsFixture(t);
  const calls: Array<{ projectId: string; sessionId?: string }> = [];
  const disposable = { projectId: 'quick-project-2', fullPath: '/workspace/gajae-quick-chat/quick-2', displayName: 'Quick chat', origin: 'auto' };
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (String(input) === '/api/providers/quick-chat-sessions' && init.method === 'POST') {
      return Response.json({ success: true, data: { sessionId: 'quick-2', project: disposable } }, { status: 201 });
    }
    return Response.json([]);
  }) as typeof fetch;
  render(createElement(MemoryRouter, null, createElement(SidebarContent, {
    ...base, projectListProps: { ...base.projectListProps,
      selectedProject: base.projectListProps.projects[0],
      onProjectSelect: (project) => { calls.push({ projectId: project!.projectId }); },
      onSessionSelect: (session, projectId) => { calls.push({ projectId, sessionId: session.id }); },
    },
  })));
  fireEvent.click(screen.getByRole('button', { name: 'Quick chat' }));
  await waitFor(() => assert.deepEqual(calls, [{ projectId: 'quick-project-2' }, { projectId: 'quick-project-2', sessionId: 'quick-2' }]));
  assert.equal(useQuickChatStore.getState().quickChat?.sessionProjectId, 'quick-project-2');
});
