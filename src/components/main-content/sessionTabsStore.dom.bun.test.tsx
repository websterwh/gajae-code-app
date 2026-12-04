import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { useSyncExternalStore } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import { closeTabs, emptyTabs, moveTab, openTab, togglePin } from './sessionTabsModel';
import { getSessionTabsSnapshot, SESSION_TABS_KEY, subscribeSessionTabs, updateSessionTabs } from './sessionTabsStore';

const mount = () => renderHook(() => useSyncExternalStore(subscribeSessionTabs, getSessionTabsSnapshot, () => emptyTabs));
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); });

test('tabs migrate from the old browser-tab storage and survive its loss and app remount', async () => {
  sessionStorage.setItem(SESSION_TABS_KEY, JSON.stringify({ tabs: [{ id: 'a', title: 'Chat A', project: 'Workspace', pinned: true }], closed: ['old'] }));
  const first = mount();
  await waitFor(() => assert.equal(first.result.current.tabs[0]?.id, 'a'));
  assert.equal(sessionStorage.getItem(SESSION_TABS_KEY), null);
  assert.equal(JSON.parse(localStorage.getItem(SESSION_TABS_KEY)!).tabs[0].pinned, true);
  act(() => {
    updateSessionTabs(state => openTab(state, { id: 'b', title: 'Chat B', project: 'Workspace', pinned: false }));
    updateSessionTabs(state => togglePin(state, 'b'));
    updateSessionTabs(state => moveTab(state, 'b', 'a'));
    updateSessionTabs(state => closeTabs(state, ['a']));
  });
  first.unmount();
  sessionStorage.clear(); // No per-tab state remains after a fresh browser tab/reload.
  const restored = mount();
  assert.deepEqual(restored.result.current, { tabs: [{ id: 'b', title: 'Chat B', project: 'Workspace', pinned: true }], closed: ['old', 'a'] });
});

test('migration adds another old window’s tabs without resurrecting shared closed entries', async () => {
  localStorage.setItem(SESSION_TABS_KEY, JSON.stringify({ tabs: [{ id: 'b', title: 'Chat B', project: '', pinned: true }], closed: ['a'] }));
  sessionStorage.setItem(SESSION_TABS_KEY, JSON.stringify({ tabs: [
    { id: 'a', title: 'Closed A', project: '', pinned: false },
    { id: 'c', title: 'Chat C', project: '', pinned: false },
  ], closed: [] }));
  const view = mount();
  await waitFor(() => assert.deepEqual(view.result.current.tabs.map(tab => tab.id), ['b', 'c']));
  assert.deepEqual(view.result.current.closed, ['a']);
});
