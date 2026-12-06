import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';

import '../../../i18n/config';

import BtwPanel from './BtwPanel';

const key = 'btw-panel-width';
const mount = () => render(createElement(BtwPanel, { question: 'Test question', sessionId: null, onClose() {}, onHandoff: () => false }));

afterEach(() => {
  cleanup();
  localStorage.removeItem(key);
});

test('side chat resizes by dragging its left edge and remembers the width', () => {
  const view = mount();
  const handle = screen.getByRole('separator', { name: 'Resize side chat' });
  const panel = screen.getByRole('complementary');
  assert.equal(panel.style.width, '448px');
  assert.equal(handle.getAttribute('aria-orientation'), 'vertical');
  fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 600 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500 });
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 500 });
  assert.equal(panel.style.width, '548px');
  assert.equal(localStorage.getItem(key), '548');
  view.unmount();
  mount();
  assert.equal(screen.getByRole('complementary').style.width, '548px');
  fireEvent.doubleClick(screen.getByRole('separator'));
  assert.equal(screen.getByRole('complementary').style.width, '448px');
});

test('side chat keyboard resizing clamps to the viewport without losing preferred width', () => {
  const previous = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
  try {
    mount();
    const handle = screen.getByRole('separator');
    const panel = screen.getByRole('complementary');
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    assert.equal(panel.style.width, '488px');
    fireEvent.keyDown(handle, { key: 'End' });
    assert.equal(panel.style.width, '960px');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 240 });
    act(() => window.dispatchEvent(new Event('resize')));
    assert.equal(panel.style.width, '240px');
    assert.equal(localStorage.getItem(key), '960');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    act(() => window.dispatchEvent(new Event('resize')));
    assert.equal(panel.style.width, '960px');
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previous });
  }
});
