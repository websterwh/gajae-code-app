import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { createElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import '../../../i18n/config';
import { QUICK_CHAT_STORAGE_KEY, useQuickChatStore } from '../../../stores/useQuickChatStore';
import { useSessionTabsPreferences } from '../../../stores/useSessionTabsPreferences';
import { SessionTabsProvider } from '../../main-content/SessionTabsContext';
import { closeTabs, openTab } from '../../main-content/sessionTabsModel';
import { updateSessionTabs } from '../../main-content/sessionTabsStore';
import SidebarContent from '../view/SidebarContent';
import { makeSidebarT, sidebarContentPropsFixture } from '../view/SidebarContent.testFixture';

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  useQuickChatStore.getState().clear();
  useSessionTabsPreferences.setState({ enabled: false });
  globalThis.fetch = originalFetch;
  localStorage.clear();
});

test('navigation and a rejected discard preserve Quick chat until explicit deletion succeeds', async () => {
  const requests: string[] = [];
  let rejectDelete = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    requests.push(`${init.method ?? 'GET'} ${typeof input === 'string' ? input : input.toString()}`);
    if (init.method === 'DELETE' && rejectDelete) return new Response(null, { status: 409 });
    if (String(input).endsWith('/chat-workspace')) {
      return Response.json({ data: { projectId: 'chat', conversationMode: 'chat' } });
    }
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

  const sidebar = (id: string) => <MemoryRouter>
    <SidebarContent {...base} projectListProps={{ ...base.projectListProps, selectedSession: { id } }} />
  </MemoryRouter>;
  const view = render(sidebar('quick-1'));
  view.rerender(sidebar('session-running'));

  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat' })); });
  assert.ok(screen.getByText('Quick chat'));
  fireEvent.click(screen.getByRole('button', { name: 'Code' }));
  assert.equal(requests.some(request => request.startsWith('DELETE')), false);
  const tabState = localStorage.getItem('session-tabs-v1');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete quick chat' })); });
  assert.equal(useQuickChatStore.getState().quickChat?.sessionId, 'quick-1');
  assert.equal(localStorage.getItem('session-tabs-v1'), tabState);
  assert.ok(localStorage.getItem(QUICK_CHAT_STORAGE_KEY));
  rejectDelete = false;
  fireEvent.click(screen.getByRole('button', { name: 'Delete quick chat' }));

  await waitFor(() => {
    assert.equal(requests.filter(request => request === 'DELETE /api/providers/sessions/quick-1?force=true&discardWorktree=true').length, 2);
    assert.equal(useQuickChatStore.getState().quickChat, null);
  });
  assert.equal(localStorage.getItem(QUICK_CHAT_STORAGE_KEY), null);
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
  assert.equal(JSON.parse(localStorage.getItem(QUICK_CHAT_STORAGE_KEY)!).owner.fullPath, disposable.fullPath);
  fireEvent.click(screen.getByTitle('Quick chat — kept until you delete it'));
  assert.deepEqual(calls.slice(2), [{ projectId: 'quick-project-2', sessionId: 'quick-2' }]);
});

test('a running session returns to Active when its tab closes', async () => {
  const base = sidebarContentPropsFixture(await makeSidebarT());
  const { projects, activeSessions } = base.projectListProps;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useSessionTabsPreferences.setState({ enabled: true });
  updateSessionTabs(state => openTab(state, { id: 'session-running', title: 'Running', project: 'Workspace', pinned: false }));
  render(<MemoryRouter>
    <QueryClientProvider client={client}>
      <SessionTabsProvider projects={projects} project={projects[0]} session={null} available
        activeId={null} processing={activeSessions} navigate={() => {}} newSession={() => {}}>
        <SidebarContent {...base} />
      </SessionTabsProvider>
    </QueryClientProvider>
  </MemoryRouter>);
  const counts = () => screen.getByTestId('sidebar-work-counts').querySelector('[aria-label="1 running"]');
  assert.equal(counts(), null);
  act(() => updateSessionTabs(state => closeTabs(state, ['session-running'])));
  assert.ok(counts());
  client.clear();
});
