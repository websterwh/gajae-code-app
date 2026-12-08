import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';

import type { NormalizedMessage, SessionStore } from '../../../stores/useSessionStore';
import { useSessionAttentionStore } from '../../../stores/useSessionAttentionStore';
import { AGENT_SIDEBAR_STORAGE_KEY } from '../agentSidebarState';
import { useAgentSidebar } from '../hooks/useAgentSidebar';

import AgentSidebar, { type AgentSidebarProps } from './AgentSidebar';

const originalFetch = globalThis.fetch;
let requests: string[] = [];

/** Seeds the persisted record; extra fields mimic a record from the old resizable rail. */
function seed(state: { open: boolean; width?: number }) {
  localStorage.setItem(AGENT_SIDEBAR_STORAGE_KEY, JSON.stringify(state));
}

function persisted(): { open: boolean } {
  return JSON.parse(localStorage.getItem(AGENT_SIDEBAR_STORAGE_KEY) ?? 'null');
}

/** A session store whose window can carry a structured todo_write result, like the chat's. */
function createStore(phases: unknown[] = []) {
  const messages: NormalizedMessage[] = phases.length
    ? [{
        id: 'todo-1', sessionId: 'session-1', provider: 'gjc', kind: 'tool_use',
        timestamp: '2026-09-12T00:00:00Z', toolId: 'todo-1', toolName: 'todo_write',
        toolInput: { ops: [] }, toolResult: { content: 'Updated', isError: false, toolUseResult: { phases } },
      } as unknown as NormalizedMessage]
    : [];
  return { getMessages: () => messages, subscribeSession: () => () => {} } as unknown as SessionStore;
}

function Harness({ mobile = false, sessionStore = createStore(), goalControls }: { mobile?: boolean; sessionStore?: SessionStore; goalControls?: AgentSidebarProps['goalControls'] }) {
  const sidebar = useAgentSidebar();
  // The WORK lane reads the ego browser surface through TanStack Query, which
  // the app provides at its root; the stubbed fetch below answers it as "off".
  return createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }) },
    createElement('div', null,
    createElement('button', { onClick: sidebar.open }, 'Open'),
    createElement('button', { onClick: sidebar.toggle }, 'Toggle'),
    sidebar.isOpen
      ? createElement(AgentSidebar, {
        isMobile: mobile,
        projectId: 'project-alpha',
        projectPath: '/work/alpha',
        sessionId: 'session-1',
        onClose: sidebar.close,
        sessionStore,
        goalControls,
        blocks: sidebar.blocks,
        onToggleBlock: sidebar.toggleBlock,
        onMoveBlock: sidebar.moveBlock,
      })
      : null,
    ),
  );
}

const lane = () => screen.getByRole('complementary', { name: 'agentSidebar.title' });

beforeEach(() => {
  requests = [];
  globalThis.fetch = (async (input) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ branch: 'main', modified: ['a.ts'], added: [], deleted: [], untracked: ['b.md'], staged: [] }), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(AGENT_SIDEBAR_STORAGE_KEY);
  localStorage.removeItem('agent-sidebar-width');
  useSessionAttentionStore.setState({ pendingInput: {}, outcomes: {}, lastViewedAt: {} });
  globalThis.fetch = originalFetch;
});

test('the sidebar starts closed and opening it persists the open state', async () => {
  render(createElement(Harness));

  assert.equal(screen.queryByRole('complementary'), null);

  fireEvent.click(screen.getByText('Open'));

  assert.ok(lane());
  assert.equal(persisted().open, true);
  await within(lane()).findByText('main');
});

test('the header toggle opens and closes the sidebar in turn', async () => {
  render(createElement(Harness));

  fireEvent.click(screen.getByText('Toggle'));
  assert.ok(lane());
  assert.equal(persisted().open, true);
  await within(lane()).findByText('main');

  fireEvent.click(screen.getByText('Toggle'));
  assert.equal(screen.queryByRole('complementary'), null);
  assert.equal(persisted().open, false);
});

test('a width saved by the old resizable rail is dropped on the next write, without breaking open and close', async () => {
  seed({ open: false, width: 640 });
  render(createElement(Harness));

  fireEvent.click(screen.getByText('Toggle'));
  await within(lane()).findByText('main');
  fireEvent.click(screen.getByText('Toggle'));

  assert.equal(persisted().open, false);
  // The stale width is gone; the layout is the record's other half.
  assert.deepEqual(Object.keys(persisted()).sort(), ['blocks', 'layoutVersion', 'open']);
});

test('the desktop lane holds the environment card with the existing git summary and its refresh', async () => {
  seed({ open: true });
  render(createElement(Harness));

  const region = within(lane()).getByRole('region', { name: 'agentSidebar.environment.title' });
  await within(region).findByText('main');
  assert.ok(within(region).getByText('2'));
  assert.ok(within(region).getByTitle('/work/alpha'));
  // The lane also polls its export list, so only the Git calls are counted here.
  const gitRequests = () => requests.filter((request) => request.startsWith('/api/git/status'));
  assert.deepEqual(gitRequests(), ['/api/git/status?project=project-alpha&sessionId=session-1']);

  // No header, no close, no separator: the refresh is the lane's only control.
  assert.equal(within(lane()).queryByRole('heading', { level: 2 }), null);
  assert.ok(screen.getByRole('separator'));
  const buttons = within(lane()).getAllByRole('button');
  assert.equal(buttons.length, 6);
  assert.equal(buttons[0].getAttribute('aria-label'), 'agentSidebar.environment.refresh');
  assert.equal(buttons.at(-1)?.getAttribute('aria-label'), 'agentSidebar.layout.title');

  fireEvent.click(buttons[0]);
  await waitFor(() => assert.equal(gitRequests().length, 2));
});

test('the desktop lane resizes by keyboard and remembers its width', async () => {
  seed({ open: true, width: 1_200 });
  render(createElement(Harness));

  const element = lane();
  assert.match(element.getAttribute('style') ?? '', /width: 320px/);
  const handle = screen.getByRole('separator');
  fireEvent.keyDown(handle, { key: 'ArrowLeft' });
  assert.match(element.getAttribute('style') ?? '', /width: 330px/);
  assert.equal(localStorage.getItem('agent-sidebar-width'), '330');
  assert.doesNotMatch(element.className, /border-l|bg-sidebar|inset-y-0/);
  assert.match(element.className, /\bshrink-0\b/);
  await within(element).findByText('main');
});

test('the WORK block appears under the environment in the same card when the session has todos', async () => {
  seed({ open: true });
  render(createElement(Harness, {
    sessionStore: createStore([{ name: '', tasks: [
      { content: 'Inspect current code', status: 'completed', notes: [] },
      { content: 'Implement sidebar work block', status: 'in_progress', notes: [] },
    ] }]),
  }));

  const card = within(lane()).getByRole('region', { name: 'agentSidebar.environment.title' }).parentElement!;
  const work = within(card).getByRole('region', { name: 'agentSidebar.work.title' });
  assert.match(work.className, /border-t/);
  assert.ok(within(work).getByText('Implement sidebar work block'));
  assert.equal(within(work).queryByText('agentSidebar.work.working'), null);
});

test('an idle session without todos leaves the card to the environment alone', async () => {
  seed({ open: true });
  render(createElement(Harness));

  await within(lane()).findByText('main');
  assert.equal(within(lane()).queryByRole('region', { name: 'agentSidebar.work.title' }), null);
});

test('the mobile drawer is dismissed by its backdrop even from a record that still carries a width', async () => {
  seed({ open: true, width: 1_200 });
  render(createElement(Harness, { mobile: true }));

  const drawer = lane();
  assert.match(drawer.className, /fixed inset-y-0 right-0/);
  assert.ok(within(drawer).getByRole('heading', { level: 2, name: 'agentSidebar.title' }));
  assert.ok(within(drawer).getByRole('region', { name: 'agentSidebar.environment.title' }));
  assert.equal(screen.queryByRole('separator'), null);
  await within(drawer).findByText('main');

  const backdrop = screen.getAllByRole('button', { name: 'agentSidebar.close' })[0];
  assert.match(backdrop.className, /fixed inset-0/);
  fireEvent.click(backdrop);

  assert.equal(screen.queryByRole('complementary'), null);
  assert.equal(persisted().open, false);
});

test('the lane carries the Action Required section only while the session awaits an answer', async () => {
  seed({ open: true });
  render(createElement(Harness));

  await within(lane()).findByText('main');
  assert.equal(within(lane()).queryByRole('region', { name: 'agentSidebar.actionRequired.title' }), null);

  act(() => { useSessionAttentionStore.getState().addPendingInput('session-1', 'approval-1'); });
  const pending = within(lane()).getByRole('region', { name: 'agentSidebar.actionRequired.title' });
  assert.ok(within(pending).getByText('agentSidebar.actionRequired.waiting'));

  act(() => { useSessionAttentionStore.getState().clearPendingInput('session-1'); });
  assert.equal(within(lane()).queryByRole('region', { name: 'agentSidebar.actionRequired.title' }), null);
});

test('the mobile close button dismisses the drawer', async () => {
  seed({ open: true });
  render(createElement(Harness, { mobile: true }));

  await within(lane()).findByText('main');
  const closeButton = within(lane()).getByRole('button', { name: 'agentSidebar.close' });
  fireEvent.click(closeButton);

  assert.equal(screen.queryByRole('complementary'), null);
  assert.equal(persisted().open, false);
});


test('non-repositories hide the Git actions and repository-specific rows', async () => {
  globalThis.fetch = (async (input) => {
    requests.push(String(input));
    return new Response(JSON.stringify(String(input).includes('/api/git/status') ? { isRepository: false } : {}), { status: 200 });
  }) as typeof fetch;
  seed({ open: true });
  render(createElement(Harness));
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'agentSidebar.environment.refresh' }), null));
  assert.equal(screen.queryByRole('region', { name: 'agentSidebar.git.title' }), null);
  assert.equal(screen.queryByText('agentSidebar.environment.changes'), null);
  assert.ok(screen.getByTitle('/work/alpha'));
});

test('git actions use the selected session checkout and local commits need no GitHub token', async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.includes('/api/git/status')) return new Response(JSON.stringify({ branch: 'topic', hasRemotes: true, staged: ['a.ts'] }));
    if (url.startsWith('/api/git/')) { calls.push({ url, body: JSON.parse(String(init?.body)) }); return new Response(JSON.stringify({ success: true, output: 'done' })); }
    return new Response('{}');
  }) as typeof fetch;
  seed({ open: true });
  render(createElement(Harness));
  fireEvent.click(await screen.findByRole('button', { name: 'agentSidebar.git.pull' }));
  await waitFor(() => assert.equal(calls.length, 1));
  fireEvent.click(await screen.findByRole('button', { name: 'agentSidebar.git.commit' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'agentSidebar.git.message' }), { target: { value: 'test commit' } });
  fireEvent.click(screen.getByRole('button', { name: 'agentSidebar.git.submit' }));
  await waitFor(() => assert.equal(calls.length, 2));
  assert.deepEqual(calls, [
    { url: '/api/git/pull', body: { project: 'project-alpha', sessionId: 'session-1' } },
    { url: '/api/git/commit', body: { project: 'project-alpha', sessionId: 'session-1', message: 'test commit' } },
  ]);
});

test('every sidebar block including Goal is controlled by the persisted pencil layout', () => {
  seed({ open: true });
  const goalControls = { pending: false, connected: true, control: async () => {}, refresh: () => {},
    snapshot: { goal: { objective: 'Test sidebar visibility', status: 'active', tokensUsed: 0 }, canControl: true } } as unknown as AgentSidebarProps['goalControls'];
  render(createElement(Harness, { goalControls }));
  assert.ok(screen.getByText('Test sidebar visibility'));
  fireEvent.click(screen.getByRole('button', { name: 'agentSidebar.layout.title' }));
  const boxes = screen.getAllByRole('checkbox');
  assert.equal(boxes.length, 7);
  const goal = boxes[0];
  assert.equal((goal as HTMLInputElement).checked, true);
  fireEvent.click(goal);
  assert.equal(screen.queryByText('Test sidebar visibility'), null);
  assert.equal((JSON.parse(localStorage.getItem(AGENT_SIDEBAR_STORAGE_KEY)!).blocks[0]).visible, false);
  fireEvent.click(goal);
  assert.ok(screen.getByText('Test sidebar visibility'));
});


test('a legacy appended Goal appears first in the editor and sidebar, and moves with the editor', () => {
  localStorage.setItem(AGENT_SIDEBAR_STORAGE_KEY, JSON.stringify({
    open: true,
    blocks: ['environment', 'git', 'stats', 'work', 'actionRequired', 'exports', 'goal'].map(block => ({ block, visible: true })),
  }));
  const goalControls = { pending: false, connected: true, control: async () => {}, refresh: () => {},
    snapshot: { goal: { objective: 'Goal order check', status: 'active', tokensUsed: 0 }, canControl: true } } as unknown as AgentSidebarProps['goalControls'];
  render(createElement(Harness, { goalControls }));
  const goal = screen.getByText('Goal order check').closest('section')!;
  const environment = within(lane()).getByRole('region', { name: 'agentSidebar.environment.title' });
  assert.ok(goal.compareDocumentPosition(environment) & Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(screen.getByRole('button', { name: 'agentSidebar.layout.title' }));
  const rows = within(screen.getByRole('group', { name: 'agentSidebar.layout.title' })).getAllByRole('listitem');
  assert.match(rows[0]!.textContent ?? '', /Goal/u);
  fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' });
  assert.ok(environment.compareDocumentPosition(goal) & Node.DOCUMENT_POSITION_FOLLOWING);
  const reordered = within(screen.getByRole('group', { name: 'agentSidebar.layout.title' })).getAllByRole('listitem');
  assert.match(reordered[1]!.textContent ?? '', /Goal/u);
});
