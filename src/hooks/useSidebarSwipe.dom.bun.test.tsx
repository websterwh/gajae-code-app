import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { act, cleanup, renderHook } from '@testing-library/react';

import { resetAppShellStore, useAppShellStore } from '../stores/useAppShellStore';

import { useSidebarSwipe } from './useSidebarSwipe';

let calls: string[] = [];
const open = () => { calls.push('open right'); };
const close = () => { calls.push('close right'); };
const leftOpen = () => useAppShellStore.getState().sidebarOpen;

function touch(type: string, target: Element, points: Array<[number, number]>) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, 'touches', { value: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
  act(() => { target.dispatchEvent(event); });
}

function swipe(dx: number, dy = 0, target: Element = document.body) {
  touch('touchstart', target, [[200, 300]]);
  touch('touchmove', target, [[200 + dx / 2, 300 + dy / 2]]);
  touch('touchmove', target, [[200 + dx, 300 + dy]]);
  touch('touchend', target, []);
}

function add(html: string): Element {
  document.body.innerHTML = html;
  return document.body.querySelector('[data-target]')!;
}

beforeEach(() => { calls = []; resetAppShellStore(); });
afterEach(() => { cleanup(); document.body.innerHTML = ''; resetAppShellStore(); });

test('swiping right opens the left sidebar and swiping left closes it', () => {
  renderHook(() => useSidebarSwipe(true, { isOpen: false, open, close }));
  swipe(100);
  assert.equal(leftOpen(), true);
  swipe(-100);
  assert.equal(leftOpen(), false);
  assert.deepEqual(calls, [], 'closing the left sidebar does not open the right one');
});

test('swiping left opens the right sidebar and swiping right only closes it', () => {
  const view = renderHook(({ isOpen }) => useSidebarSwipe(true, { isOpen, open, close }), { initialProps: { isOpen: false } });
  swipe(-100);
  view.rerender({ isOpen: true });
  swipe(100);
  assert.deepEqual(calls, ['open right', 'close right']);
  assert.equal(leftOpen(), false);
});

test('a swipe from the backdrop that closes the left sidebar does not open the right one', () => {
  renderHook(() => useSidebarSwipe(true, { isOpen: false, open, close }));
  const backdrop = add('<button data-target></button>');
  backdrop.addEventListener('touchstart', () => useAppShellStore.getState().setSidebarOpen(false));
  useAppShellStore.getState().setSidebarOpen(true);
  swipe(-100, 0, backdrop);
  assert.equal(leftOpen(), false);
  assert.deepEqual(calls, []);
});

test('scrolling, short moves and pinches do nothing', () => {
  renderHook(() => useSidebarSwipe(true, { isOpen: false, open, close }));
  swipe(80, 100);
  swipe(40);
  touch('touchstart', document.body, [[200, 300]]);
  touch('touchmove', document.body, [[300, 300], [100, 300]]);
  assert.equal(leftOpen(), false);
  assert.deepEqual(calls, []);
});

test('surfaces with their own sideways drag keep it', () => {
  renderHook(() => useSidebarSwipe(true, { isOpen: false, open, close }));
  for (const html of [
    '<div role="tablist"><button data-target></button></div>',
    '<div data-swipe-ignore><p data-target></p></div>',
    '<div aria-modal="true"></div><p data-target></p>',
  ]) swipe(100, 0, add(html));
  const field = add('<textarea data-target></textarea>') as HTMLTextAreaElement;
  field.focus();
  swipe(100, 0, field);
  const code = add('<pre style="overflow-x: auto"><code data-target></code></pre>');
  Object.defineProperty(code.parentElement!, 'scrollWidth', { value: 900 });
  Object.defineProperty(code.parentElement!, 'clientWidth', { value: 300 });
  swipe(100, 0, code);
  assert.equal(leftOpen(), false);

  swipe(100, 0, add('<textarea data-target></textarea>'));
  assert.equal(leftOpen(), true, 'a field that is not being edited does not block the swipe');
});

test('without a right sidebar, or on desktop, there is nothing to open', () => {
  const view = renderHook(({ enabled }) => useSidebarSwipe(enabled), { initialProps: { enabled: true } });
  swipe(-100);
  assert.deepEqual(calls, []);
  view.rerender({ enabled: false });
  swipe(100);
  assert.equal(leftOpen(), false);
});
