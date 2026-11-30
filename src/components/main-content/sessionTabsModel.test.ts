import assert from 'node:assert/strict';
import test from 'node:test';

import { closeEmptyDraftTabs, closeTabs, emptyTabs, moveTab, openTab, promoteDraftTab, renameTab, restoreTabs, tabDropTarget, togglePin } from './sessionTabsModel';
const tab = (id: string) => ({ id, title: id, project: 'test', pinned: false });

test('reopening a session focuses the same entry without duplicates', () => {
  const one = openTab(emptyTabs, tab('a'));
  assert.equal(openTab(one, tab('a')), one);
  assert.equal(openTab(togglePin(one, 'a'), { ...tab('a'), title: 'new title' }).tabs[0].pinned, true);
});
test('closing only removes navigation entries and records dismissed runs', () => {
  const state = openTab(openTab(emptyTabs, tab('a')), tab('b'));
  const closed = closeTabs(state, ['a']);
  assert.deepEqual(closed.tabs.map((entry) => entry.id), ['b']);
  assert.deepEqual(closed.closed, ['a']);
  assert.deepEqual(openTab(closed, tab('a')).closed, []);
  assert.equal(state.tabs.length, 2);
});
test('reorder and restore pin state', () => {
  const state = togglePin(moveTab(openTab(openTab(emptyTabs, tab('a')), tab('b')), 'a', 'b'), 'a');
  assert.deepEqual(restoreTabs(JSON.stringify(state)), state);
  assert.deepEqual(state.tabs.map((entry) => entry.id), ['b', 'a']);
  assert.deepEqual(restoreTabs('broken'), emptyTabs);
});

test('renaming a pinned or inactive tab preserves navigation and never reopens a closed tab', () => {
  const state = togglePin(openTab(openTab(emptyTabs, tab('a')), tab('b')), 'a');
  const renamed = renameTab(state, 'a', 'New title');
  assert.deepEqual(renamed.tabs, [{ ...tab('a'), title: 'New title', pinned: true }, tab('b')]);
  const closed = closeTabs(renamed, ['a']);
  assert.equal(renameTab(closed, 'a', 'Later title'), closed);
  assert.equal(restoreTabs(JSON.stringify(renamed)).tabs[0].title, 'New title');
});

test('drag targets use tab midpoints and support moving across multiple tabs in either direction', () => {
  const rows = [{ id: 'a', midpoint: 50 }, { id: 'b', midpoint: 140 }, { id: 'c', midpoint: 240 }];
  assert.equal(tabDropTarget(rows, 'a', 139), null);
  assert.equal(tabDropTarget(rows, 'a', 140), 'b');
  assert.equal(tabDropTarget(rows, 'a', 250), 'c');
  assert.equal(tabDropTarget(rows, 'c', 40), 'a');
  assert.equal(tabDropTarget(rows, 'b', 100), null);
  assert.equal(tabDropTarget(rows, 'missing', 200), null);
});

test('empty draft tabs persist independently and promote in place', () => {
  const first = { ...tab('draft-tab:a'), draftProjectId: 'p' };
  const second = { ...tab('draft-tab:b'), draftProjectId: 'p' };
  const state = togglePin(openTab(openTab(emptyTabs, first), second), first.id);
  assert.deepEqual(restoreTabs(JSON.stringify(state)), state);
  const running = openTab(state, tab('real'));
  const promoted = promoteDraftTab(running, first.id, tab('real'));
  assert.deepEqual(promoted.tabs, [{ ...tab('real'), pinned: true }, second]);
  assert.deepEqual(closeTabs(promoted, ['real']).tabs, [second]);
});


test('only verified empty inactive draft tabs auto-close', () => {
  const ids = ['empty', 'typed', 'unknown', 'pinned', 'active', 'promoting'];
  let state = openTab(emptyTabs, tab('real'));
  for (const id of ids) state = openTab(state, { ...tab(id), draftProjectId: 'p', pinned: id === 'pinned' });
  const emptiness = new Map<string, boolean | undefined>([['empty', true], ['typed', false], ['pinned', true], ['active', true], ['promoting', true]]);
  const next = closeEmptyDraftTabs(state, 'active', emptiness, 'promoting');
  assert.deepEqual(next.tabs.map(entry => entry.id), ['real', 'typed', 'unknown', 'pinned', 'active', 'promoting']);
});
