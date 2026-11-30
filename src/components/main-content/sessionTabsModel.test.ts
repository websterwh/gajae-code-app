import assert from 'node:assert/strict';
import test from 'node:test';

import { closeTabs, emptyTabs, moveTab, openTab, restoreTabs, togglePin } from './sessionTabsModel';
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
