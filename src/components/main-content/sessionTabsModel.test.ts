import { describe, expect, test } from 'bun:test';
import { closeTabs, emptyTabs, moveTab, openTab, restoreTabs, togglePin } from './sessionTabsModel';
const tab = (id: string) => ({ id, title: id, project: 'test', pinned: false });
describe('session tabs navigation', () => {
  test('reopening a session focuses the same entry without duplicates', () => {
    const one = openTab(emptyTabs, tab('a'));
    expect(openTab(one, tab('a'))).toBe(one);
    expect(openTab(togglePin(one, 'a'), { ...tab('a'), title: 'new title' }).tabs[0].pinned).toBe(true);
  });
  test('closing only removes navigation entries and records dismissed runs', () => {
    const state = openTab(openTab(emptyTabs, tab('a')), tab('b'));
    const closed = closeTabs(state, ['a']);
    expect(closed.tabs.map((entry) => entry.id)).toEqual(['b']);
    expect(closed.closed).toEqual(['a']);
    expect(openTab(closed, tab('a')).closed).toEqual([]);
    expect(state.tabs).toHaveLength(2);
  });
  test('reorder and restore pin state', () => {
    const state = togglePin(moveTab(openTab(openTab(emptyTabs, tab('a')), tab('b')), 'a', 'b'), 'a');
    expect(restoreTabs(JSON.stringify(state))).toEqual(state);
    expect(state.tabs.map((entry) => entry.id)).toEqual(['b', 'a']);
    expect(restoreTabs('broken')).toEqual(emptyTabs);
  });
});
