import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { useEffect, useState } from 'react';
import { I18nextProvider } from 'react-i18next';

import { useSessionTabsPreferences } from '../../../stores/useSessionTabsPreferences';
import { useQuickChatStore } from '../../../stores/useQuickChatStore';
import type { Project } from '../../../types/app';
import { SessionTabsProvider, useSessionTabs } from '../SessionTabsContext';

import SessionTabStrip from './SessionTabStrip';

const originalFetch = globalThis.fetch;
const project: Project = { projectId: 'p', displayName: 'Test project', fullPath: '/test' };
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  useSessionTabsPreferences.setState({ enabled: false, style: 'compact' });
  useQuickChatStore.getState().clear();
  sessionStorage.clear();
  localStorage.clear();
});

async function mount(style: 'compact' | 'browser') {
  useSessionTabsPreferences.setState({ enabled: true, style });
  localStorage.removeItem('session-tabs-v1');
  sessionStorage.setItem('session-tabs-v1', JSON.stringify({
    tabs: [{ id: 'a', title: 'First chat', project: 'Test project', pinned: true }, { id: 'b', title: 'Second chat', project: 'Test project', pinned: false }],
    closed: [],
  }));
  const calls: { path: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    calls.push({ path, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    return new Response('{}');
  }) as typeof fetch;
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { sidebar: {} } }, defaultNS: 'sidebar' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const navigations: string[] = [];
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <SessionTabsProvider projects={[]} project={project} session={null} activeId="a" processing={new Map()} available
          navigate={(id) => navigations.push(id)} newSession={() => undefined}>
          <SessionTabStrip />
        </SessionTabsProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { view, calls, client, navigations };
}

test('double-click renames a pinned tab and keeps its new label after reload', async () => {
  const { view, calls, client } = await mount('compact');
  // The active entry has no loaded project row; the persisted fallback
  // label must still be updated after a successful rename.
  const tab = view.getAllByRole('tab')[0];
  fireEvent.doubleClick(tab);
  const input = view.getByRole('textbox', { name: 'Rename session' });
  fireEvent.change(input, { target: { value: '  Renamed chat  ' } });
  fireEvent.submit(input.closest('form')!);
  await waitFor(() => assert.ok(view.getByRole('tab', { name: 'Renamed chat' })));
  assert.deepEqual(calls, [{ path: '/api/providers/sessions/a', method: 'PUT', body: { summary: 'Renamed chat' } }]);
  await waitFor(() => assert.equal(JSON.parse(localStorage.getItem('session-tabs-v1')!).tabs[0].title, 'Renamed chat'));
  const stored = JSON.parse(localStorage.getItem('session-tabs-v1')!);
  assert.equal(stored.tabs[0].pinned, true);
  client.clear();
});

test('right-click renames an inactive tab without navigating; Escape cancels', async () => {
  const { view, calls, client, navigations } = await mount('browser');
  fireEvent.contextMenu(view.getByRole('tab', { name: 'Second chat' }));
  fireEvent.click(view.getByRole('button', { name: 'Rename session' }));
  const input = view.getByRole('textbox', { name: 'Rename session' });
  fireEvent.change(input, { target: { value: 'Discard me' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  assert.ok(view.getByRole('tab', { name: 'Second chat' }));
  assert.deepEqual(calls, []);
  fireEvent.contextMenu(view.getByRole('tab', { name: 'Second chat' }));
  fireEvent.click(view.getByRole('button', { name: 'Rename session' }));
  const next = view.getByRole('textbox', { name: 'Rename session' });
  fireEvent.change(next, { target: { value: 'Inactive renamed' } });
  fireEvent.click(view.getByRole('button', { name: 'Save' }));
  await waitFor(() => assert.ok(view.getByRole('tab', { name: 'Inactive renamed' })));
  assert.deepEqual(calls, [{ path: '/api/providers/sessions/b', method: 'PUT', body: { summary: 'Inactive renamed' } }]);
  assert.deepEqual(navigations, []);
  client.clear();
});

test('dragging the tab title reorders without opening the session and persists the order', async () => {
  for (const style of ['compact', 'browser'] as const) {
    const { view, calls, client, navigations } = await mount(style);
    const first = view.getAllByRole('tab')[0];
    const second = view.getByRole('tab', { name: 'Second chat' });
    const strip = view.getByRole('tablist');
    const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 32, width: right - left, height: 32, x: left, y: 0, toJSON: () => ({}) });
    strip.getBoundingClientRect = () => rect(0, 300);
    first.parentElement!.getBoundingClientRect = () => rect(0, 100);
    second.parentElement!.getBoundingClientRect = () => rect(100, 200);
    fireEvent.pointerDown(second, { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: 150, clientY: 16 });
    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 30, clientY: 16 });
    assert.ok(first.parentElement!.style.boxShadow.includes('2px'));
    fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 30, clientY: 16 });
    fireEvent.click(second, { detail: 1 });
    assert.equal(view.getAllByRole('tab')[0], second);
    assert.deepEqual(navigations, []);
    assert.deepEqual(calls, []);
    assert.deepEqual(JSON.parse(localStorage.getItem('session-tabs-v1')!).tabs.map((entry: { id: string }) => entry.id), ['b', 'a']);
    // A new ordinary click still selects the tab, and a double click still edits.
    fireEvent.pointerDown(second, { pointerId: 2, pointerType: 'mouse', isPrimary: true, button: 0, clientX: 30, clientY: 16 });
    fireEvent.pointerUp(window, { pointerId: 2, pointerType: 'mouse', isPrimary: true, clientX: 30, clientY: 16 });
    fireEvent.click(second, { detail: 1 });
    assert.deepEqual(navigations, ['b']);
    fireEvent.doubleClick(second);
    assert.ok(view.getByRole('textbox', { name: 'Rename session' }));
    cleanup();
    client.clear();
  }
});

test('touch long-press drags a tab to reorder, while an immediate swipe cancels drag', async () => {
  const { view, client, navigations } = await mount('compact');
  const first = view.getAllByRole('tab')[0];
  const second = view.getByRole('tab', { name: 'Second chat' });
  const strip = view.getByRole('tablist');
  const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 32, width: right - left, height: 32, x: left, y: 0, toJSON: () => ({}) });
  strip.getBoundingClientRect = () => rect(0, 300);
  first.parentElement!.getBoundingClientRect = () => rect(0, 100);
  second.parentElement!.getBoundingClientRect = () => rect(100, 200);

  // Immediate horizontal swipe cancels the hold timer so scrolling works.
  fireEvent.pointerDown(second, { pointerId: 10, pointerType: 'touch', isPrimary: true, clientX: 150, clientY: 16 });
  fireEvent.pointerMove(window, { pointerId: 10, pointerType: 'touch', isPrimary: true, clientX: 120, clientY: 16 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  fireEvent.pointerUp(window, { pointerId: 10, pointerType: 'touch', isPrimary: true, clientX: 30, clientY: 16 });
  assert.equal(view.getAllByRole('tab')[0], first);

  // Long-press with slight finger wobble enables drag, locks scrolling, captures pointer, and reorders on release.
  const captured: number[] = [];
  const released: number[] = [];
  second.parentElement!.setPointerCapture = (id: number) => { captured.push(id); };
  second.parentElement!.releasePointerCapture = (id: number) => { released.push(id); };
  fireEvent.pointerDown(second, { pointerId: 11, pointerType: 'touch', isPrimary: true, clientX: 150, clientY: 16 });
  fireEvent.pointerMove(window, { pointerId: 11, pointerType: 'touch', isPrimary: true, clientX: 140, clientY: 16 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(captured, [], 'holding alone only arms the drag');
  assert.equal(strip.style.overflowX, 'hidden');
  assert.equal(strip.style.touchAction, 'none');
  const moveEvent = new Event('touchmove', { bubbles: true, cancelable: true });
  window.dispatchEvent(moveEvent);
  assert.equal(moveEvent.defaultPrevented, true);
  fireEvent.pointerMove(window, { pointerId: 11, pointerType: 'touch', isPrimary: true, clientX: 30, clientY: 16 });
  assert.deepEqual(captured, [11]);
  assert.ok(first.parentElement!.style.boxShadow.includes('2px'));
  fireEvent.pointerUp(window, { pointerId: 11, pointerType: 'touch', isPrimary: true, clientX: 30, clientY: 16 });
  assert.deepEqual(released, [11]);
  fireEvent.click(second, { detail: 1 });
  assert.equal(view.getAllByRole('tab')[0], second);
  assert.deepEqual(navigations, []);
  cleanup();
  client.clear();
});

test('drag cancelled with Escape or released outside the tab strip does not reorder', async () => {
  const { view, client } = await mount('compact');
  const first = view.getAllByRole('tab')[0];
  const second = view.getAllByRole('tab')[1];
  const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 32, width: right - left, height: 32, x: left, y: 0, toJSON: () => ({}) });
  view.getByRole('tablist').getBoundingClientRect = () => rect(0, 300);
  first.parentElement!.getBoundingClientRect = () => rect(0, 100);
  second.parentElement!.getBoundingClientRect = () => rect(100, 200);
  fireEvent.pointerDown(first, { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: 50, clientY: 16 });
  fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 180, clientY: 16 });
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: 180, clientY: 16 });
  assert.equal(view.getAllByRole('tab')[0], first);
  fireEvent.pointerDown(first, { pointerId: 2, pointerType: 'mouse', isPrimary: true, button: 0, clientX: 50, clientY: 16 });
  fireEvent.pointerMove(window, { pointerId: 2, pointerType: 'mouse', isPrimary: true, clientX: 180, clientY: 16 });
  fireEvent.pointerUp(window, { pointerId: 2, pointerType: 'mouse', isPrimary: true, clientX: 180, clientY: 100 });
  assert.equal(view.getAllByRole('tab')[0], first);
  client.clear();
});

test('empty session tabs remain selectable, independent and promote without a duplicate', async () => {
  useSessionTabsPreferences.setState({ enabled: true, style: 'compact' });
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { sidebar: {} } }, defaultNS: 'sidebar' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness() {
    const [active, setActive] = useState('existing');
    const [draftId, setDraft] = useState<string | null>(null);
    const [promoted, setPromoted] = useState<{ draftId: string; sessionId: string } | null>(null);
    return <SessionTabsProvider projects={[project]} project={project} session={null}
      activeId={active} draftId={draftId} promotedDraft={promoted} processing={new Map()} available
      navigate={(id) => { setDraft(null); setActive(id); }}
      openDraft={(_project, id) => { setDraft(id); setActive(id); }}
      newSession={() => { setDraft(null); setActive(''); }}>
      <SessionTabStrip />
      <button type="button" onClick={() => { if (draftId) { setPromoted({ draftId, sessionId: 'real-session' }); setDraft(null); setActive('real-session'); } }}>Establish session</button>
    </SessionTabsProvider>;
  }
  const view = render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><Harness /></QueryClientProvider></I18nextProvider>);
  fireEvent.click(view.getByRole('button', { name: 'New session' }));
  fireEvent.click(view.getByRole('button', { name: 'New session' }));
  const drafts = view.getAllByRole('tab', { name: 'New session' });
  assert.equal(drafts.length, 2);
  fireEvent.click(view.getByRole('tab', { name: 'existing' }));
  assert.equal(view.getAllByRole('tab', { name: 'New session' }).length, 2);
  fireEvent.click(drafts[0]);
  assert.equal(drafts[0].getAttribute('aria-selected'), 'true');
  fireEvent.click(view.getByRole('button', { name: 'Establish session' }));
  await waitFor(() => assert.equal(view.getAllByRole('tab', { name: 'New session' }).length, 2));
  const stored = JSON.parse(localStorage.getItem('session-tabs-v1')!);
  assert.equal(stored.tabs.filter((tab: { draftProjectId?: string }) => tab.draftProjectId).length, 1);
  assert.equal(stored.tabs.filter((tab: { id: string }) => tab.id === 'real-session').length, 1);
  client.clear();
});


test('compact tabs show workspace subtitles, browser tabs do not', async () => {
  for (const style of ['compact', 'browser'] as const) {
    const { view, client } = await mount(style);
    const first = view.getByRole('tab', { name: 'First chat' });
    assert.equal(first.textContent?.includes('Test project'), style === 'compact');
    cleanup();
    client.clear();
  }
});


test('leaving a mode closes verified empty drafts even with the tab strip disabled', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  sessionStorage.setItem('session-tabs-v1', JSON.stringify({ tabs: [
    { id: 'empty', title: 'Empty', project: 'Chat', pinned: false, draftProjectId: 'chat' },
    { id: 'typed', title: 'Typed', project: 'Chat', pinned: false, draftProjectId: 'chat' },
    { id: 'real', title: 'Existing session', project: 'Code', pinned: false },
  ], closed: [] }));
  function DraftReporter() {
    const reportDraft = useSessionTabs()?.reportDraft;
    useEffect(() => { reportDraft?.('empty', true); reportDraft?.('typed', false); }, [reportDraft]);
    return null;
  }
  function Harness() {
    const [active, setActive] = useState<string | null>('empty');
    return <SessionTabsProvider projects={[project]} project={active ? project : null} session={null}
      activeId={active} draftId={active} processing={new Map()} available navigate={() => {}} newSession={() => {}}>
      <DraftReporter />
      <button onClick={() => setActive(null)}>Switch to empty Code mode</button>
    </SessionTabsProvider>;
  }
  const view = render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
  fireEvent.click(view.getByRole('button', { name: 'Switch to empty Code mode' }));
  await waitFor(() => {
    const saved = JSON.parse(localStorage.getItem('session-tabs-v1')!);
    assert.deepEqual(saved.tabs.map((tab: { id: string }) => tab.id), ['typed', 'real']);
  });
  client.clear();
});

test('the mouse wheel scrolls overflowing session tabs horizontally and preserves zoom gestures', async () => {
  const { view, calls } = await mount('compact');
  const strip = view.getByRole('tablist');
  Object.defineProperties(strip, { scrollWidth: { value: 1000 }, clientWidth: { value: 300 } });
  fireEvent.wheel(strip, { deltaY: 120 });
  assert.equal(strip.scrollLeft, 120);
  fireEvent.wheel(strip, { deltaX: 60, deltaY: 0 });
  assert.equal(strip.scrollLeft, 180);
  fireEvent.wheel(strip, { deltaY: 1, deltaMode: 1 });
  assert.equal(strip.scrollLeft, 212);
  const zoom = new WheelEvent('wheel', { deltaY: 100 });
  Object.defineProperty(zoom, 'ctrlKey', { value: true });
  fireEvent(strip, zoom);
  assert.equal(strip.scrollLeft, 212);
  assert.equal(calls.length, 0, 'scrolling never sends or starts work');
});


test('shared tabs apply another browser tab’s order, pins and closures without navigating this window', async () => {
  const { view, client, navigations, calls } = await mount('compact');
  const remote = JSON.stringify({ tabs: [
    { id: 'c', title: 'Third chat', project: 'Other project', pinned: true },
    { id: 'b', title: 'Second chat', project: 'Test project', pinned: false },
  ], closed: ['a'] });
  localStorage.setItem('session-tabs-v1', remote);
  fireEvent(window, new StorageEvent('storage', { key: 'session-tabs-v1', newValue: remote, storageArea: localStorage }));
  await waitFor(() => assert.deepEqual(view.getAllByRole('tab').map(tab => tab.getAttribute('aria-label')), ['Third chat', 'Second chat']));
  assert.equal(view.queryByRole('tab', { name: 'First chat' }), null);
  assert.deepEqual(navigations, []);
  assert.deepEqual(calls, []);
  assert.equal(JSON.parse(localStorage.getItem('session-tabs-v1')!).tabs[0].pinned, true);
  client.clear();
});

test('a local close preserves another tab’s new entry even before its storage event arrives', async () => {
  const { view, client, navigations } = await mount('compact');
  const state = JSON.parse(localStorage.getItem('session-tabs-v1')!);
  state.tabs.push({ id: 'c', title: 'Third chat', project: 'Other project', pinned: false });
  localStorage.setItem('session-tabs-v1', JSON.stringify(state));
  fireEvent.click(view.getByRole('button', { name: 'Close tab: Second chat' }));
  await waitFor(() => assert.ok(view.getByRole('tab', { name: 'Third chat' })));
  assert.deepEqual(JSON.parse(localStorage.getItem('session-tabs-v1')!).tabs.map((tab: { id: string }) => tab.id), ['a', 'c']);
  assert.deepEqual(navigations, []);
  client.clear();
});


test('temporary chat keeps ordinary session tabs visible and opens ordinary drafts outside its disposable project', async () => {
  useSessionTabsPreferences.setState({ enabled: true, style: 'compact' });
  const normal: Project = { ...project, sessions: [{ id: 'existing', summary: 'Existing session' }] };
  const temporary: Project = { projectId: 'quick-project', displayName: 'Quick chat', fullPath: '/tmp/quick', origin: 'auto' };
  useQuickChatStore.getState().start(temporary.projectId, 'existing');
  useQuickChatStore.getState().attachSession(temporary.projectId, 'quick-session', temporary.projectId);
  localStorage.setItem('session-tabs-v1', JSON.stringify({ tabs: [
    { id: 'existing', title: 'Existing session', project: 'Test project', pinned: true },
    { id: 'other', title: 'Other session', project: 'Test project', pinned: false },
  ], closed: [] }));
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { sidebar: {} } }, defaultNS: 'sidebar' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const navigations: string[] = [];
  const drafts: string[] = [];
  const view = render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}>
    <SessionTabsProvider projects={[normal, temporary]} project={temporary} session={{ id: 'quick-session', summary: '' }}
      activeId="quick-session" processing={new Map(['quick-session', 'unopened'].map(id =>
        [id, { statusText: null, canInterrupt: true, startedAt: 1, awaitingInput: false }] as const))} available
      navigate={(id) => navigations.push(id)} openDraft={(owner) => drafts.push(owner.projectId)} newSession={() => undefined}>
      <SessionTabStrip />
    </SessionTabsProvider>
  </QueryClientProvider></I18nextProvider>);
  await waitFor(() => assert.equal(view.getByRole('tab', { name: 'Quick chat' }).getAttribute('aria-selected'), 'true'));
  assert.deepEqual(view.getAllByRole('tab').map(tab => tab.getAttribute('aria-label')), ['Existing session', 'Other session', 'Quick chat']);
  fireEvent.click(view.getByRole('tab', { name: 'Existing session' }));
  assert.deepEqual(navigations, ['existing']);
  fireEvent.click(view.getByRole('button', { name: 'New session' }));
  assert.deepEqual(drafts, ['p']);
  fireEvent.click(view.getByRole('button', { name: 'Close tab: Quick chat' }));
  assert.equal(view.queryByRole('button', { name: /Background sessions/ }), null);
  assert.equal(view.queryByRole('tab', { name: 'Quick chat' }), null);
  const stored = JSON.parse(localStorage.getItem('session-tabs-v1')!);
  assert.equal(stored.tabs[0].pinned, true);
  client.clear();
});

test('a held touch still taps or opens the menu, and hold-then-drag reorders', async () => {
  const { view, client, navigations } = await mount('compact');
  const [first, second] = view.getAllByRole('tab');
  const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 32, width: right - left, height: 32, x: left, y: 0, toJSON: () => ({}) });
  view.getByRole('tablist').getBoundingClientRect = () => rect(0, 300);
  first.parentElement!.getBoundingClientRect = () => rect(0, 100);
  second.parentElement!.getBoundingClientRect = () => rect(100, 200);
  const touch = { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientX: 150, clientY: 16 };
  const hold = async () => {
    fireEvent.pointerDown(second, touch);
    await waitFor(() => assert.equal(second.parentElement!.style.opacity, '0.5'));
  };

  await hold();
  fireEvent.pointerUp(window, touch);
  fireEvent.click(second, { detail: 1 });
  assert.deepEqual(navigations, ['b']);

  await hold();
  fireEvent.contextMenu(second);
  assert.ok(view.getByRole('button', { name: 'Rename session' }));
  fireEvent.pointerUp(window, touch);
  fireEvent.click(second, { detail: 1 });
  assert.deepEqual(navigations, ['b']);
  fireEvent.click(view.getByRole('button', { name: 'Dismiss tab menu' }));

  await hold();
  fireEvent.pointerMove(window, { ...touch, clientX: 30 });
  fireEvent.pointerUp(window, { ...touch, clientX: 30 });
  fireEvent.click(second, { detail: 1 });
  assert.deepEqual(view.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label')), ['Second chat', 'First chat']);
  assert.deepEqual(navigations, ['b']);
  client.clear();
});
