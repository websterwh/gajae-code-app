import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import { useSessionTabsPreferences } from '../../stores/useSessionTabsPreferences';

import { closeTabs, openTab, type SessionTab, type TabState } from './sessionTabsModel';
import { getSessionTabsSnapshot, updateSessionTabs } from './sessionTabsStore';
import { mergeTabs, syncSessionTabs, useSessionTabsSync } from './sessionTabsSync';

const tab = (id: string, more: Partial<SessionTab> = {}): SessionTab => ({ id, title: id, project: 'Work', pinned: false, ...more });
const state = (ids: string[], closed: string[] = []): TabState => ({ tabs: ids.map((id) => tab(id)), closed });
const ids = (value: TabState) => value.tabs.map(({ id }) => id);

test('a joining browser keeps both sets of tabs without reopening closed ones', () => {
  const merged = mergeTabs(null, state(['a', 'gone'], ['b']), state(['b'], ['gone']));
  assert.deepEqual(ids(merged), ['b', 'a']);
  assert.deepEqual(merged.closed, ['gone']);
});

test('concurrent opens, closes, pins and moves from two browsers all survive', () => {
  const base = state(['a', 'b', 'c']);
  const local: TabState = { tabs: [tab('c'), tab('a', { pinned: true }), tab('mine')], closed: ['b'] };
  const remote: TabState = { tabs: [tab('a', { title: 'Renamed' }), tab('b'), tab('c'), tab('theirs')], closed: [] };
  const merged = mergeTabs(base, local, remote);
  assert.deepEqual(ids(merged), ['c', 'a', 'theirs', 'mine']);
  assert.deepEqual(merged.tabs[1], tab('a', { title: 'Renamed', pinned: true }));
  assert.deepEqual(merged.closed, ['b']);
});

test('a tab closed elsewhere closes here, and full closed lists do not echo forever', () => {
  const list = (prefix: string) => Array.from({ length: 300 }, (_, index) => prefix + index);
  const base = state(['a', 'b'], list('x'));
  const remote = state(['b'], list('y'));
  assert.deepEqual(mergeTabs(base, base, remote), remote);
});

const originalFetch = globalThis.fetch;
let server: { revision: number; state: TabState };
let writes: TabState[];
let emit: (event: { kind: string; revision?: number }) => void;
const subscribe = (listener: typeof emit) => { emit = listener; return () => {}; };

beforeEach(() => {
  server = { revision: 3, state: state(['desktop']) };
  writes = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'PUT') return Response.json(server);
    const body = JSON.parse(String(init.body)) as typeof server;
    if (body.revision !== server.revision) return Response.json(server, { status: 409 });
    server = { revision: server.revision + 1, state: body.state };
    writes.push(body.state);
    return Response.json({ revision: server.revision });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  localStorage.clear();
  useSessionTabsPreferences.setState({ enabled: false, style: 'compact', sync: true });
});

test('tabs join the server, follow other browsers and recover from a stale write', async () => {
  updateSessionTabs(() => ({ tabs: [tab('phone'), tab('draft-tab:1', { draftProjectId: 'p' })], closed: [] }));
  useSessionTabsPreferences.setState({ enabled: true });
  renderHook(() => useSessionTabsSync(subscribe));
  await waitFor(() => assert.deepEqual(ids(server.state), ['desktop', 'phone']));
  assert.deepEqual(ids(getSessionTabsSnapshot()), ['desktop', 'draft-tab:1', 'phone']);

  server = { revision: 9, state: closeTabs(server.state, ['desktop']) };
  act(() => emit({ kind: 'session_tabs_changed', revision: 9 }));
  await waitFor(() => assert.deepEqual(ids(getSessionTabsSnapshot()), ['phone', 'draft-tab:1']));

  // Another browser wrote first and its event has not arrived yet.
  server = { revision: 10, state: openTab(server.state, tab('other')) };
  act(() => updateSessionTabs((current) => openTab(current, tab('new'))));
  await waitFor(() => assert.deepEqual(ids(server.state), ['phone', 'other', 'new']));
  await syncSessionTabs(true);
  assert.ok(writes.every((written) => !ids(written).includes('draft-tab:1')));
  assert.equal(writes.length, 2);
});

test('with sync off nothing is read or written', async () => {
  useSessionTabsPreferences.setState({ enabled: true, sync: false });
  renderHook(() => useSessionTabsSync(subscribe));
  act(() => updateSessionTabs((current) => openTab(current, tab('private'))));
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(ids(getSessionTabsSnapshot()), ['private']);
  assert.equal(server.revision, 3);
});
