import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

import { MobileDrawer } from './MobileDrawer';

const WIDTH = window.innerWidth;

function Page() {
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);
  return (
    <>
      <p>page</p>
      <textarea aria-label="message" />
      <div role="tablist"><button type="button">tab</button></div>
      <MobileDrawer side="left" open={left} onOpenChange={setLeft} closeLabel="close left" keepMounted><p>sessions</p></MobileDrawer>
      <MobileDrawer side="right" open={right} onOpenChange={setRight} closeLabel="close right"><p>agent</p></MobileDrawer>
      <output>{`${left ? 'L' : '-'}${right ? 'R' : '-'}`}</output>
    </>
  );
}

const state = () => document.querySelector('output')!.textContent;
const panel = (side: string) => document.querySelector<HTMLElement>(`[data-drawer="${side}"] > div`)!;
let clock = 1_000;

function touch(type: string, target: Element, points: Array<[number, number]>) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, 'touches', { value: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
  Object.defineProperty(event, 'timeStamp', { value: clock });
  act(() => { target.dispatchEvent(event); });
}

/** Moves in ten steps; `ms` is the time the whole drag takes. */
function drag(dx: number, { dy = 0, ms = 1_000, target = screen.getByText('page') as Element, release = true } = {}) {
  touch('touchstart', target, [[500, 300]]);
  for (let step = 1; step <= 10; step += 1) {
    clock += ms / 10;
    touch('touchmove', target, [[500 + (dx * step) / 10, 300 + (dy * step) / 10]]);
  }
  if (release) touch('touchend', target, []);
}

afterEach(() => { cleanup(); });

test('the drawer follows the finger and a slow drag settles on the nearer side', () => {
  render(<Page />);
  drag(WIDTH * 0.4, { ms: 4_000, release: false });
  const hidden = Number.parseFloat(panel('left').style.translate);
  assert.ok(hidden > -70 && hidden < -50, `partly open while dragging: ${hidden}`);
  assert.equal(state(), '--');
  touch('touchend', screen.getByText('page'), []);
  assert.equal(state(), '--', 'less than half way returns');
  drag(WIDTH * 0.7);
  assert.equal(state(), 'L-');
  drag(-WIDTH * 0.7);
  assert.equal(state(), '--', 'closing the left drawer does not open the right one');
});

test('a quick flick is enough', () => {
  render(<Page />);
  drag(-80, { ms: 60 });
  assert.equal(state(), '-R');
  drag(80, { ms: 60 });
  assert.equal(state(), '--');
});

test('a drag that is held still before the release is not a flick', () => {
  render(<Page />);
  drag(80, { ms: 60, release: false });
  clock += 500;
  touch('touchend', screen.getByText('page'), []);
  assert.equal(state(), '--');
});

test('scrolling, pinching and an interrupted drag change nothing', () => {
  render(<Page />);
  drag(100, { dy: 200, ms: 60 });
  drag(WIDTH * 0.7, { release: false });
  touch('touchstart', screen.getByText('page'), [[500, 300], [600, 300]]);
  touch('touchend', screen.getByText('page'), []);
  drag(WIDTH * 0.7, { release: false });
  touch('touchcancel', screen.getByText('page'), []);
  assert.equal(state(), '--');
});

test('surfaces with their own sideways drag keep it, but an idle text box does not block', () => {
  render(<Page />);
  const message = screen.getByLabelText('message');
  drag(80, { ms: 60, target: screen.getByText('tab') });
  message.focus();
  drag(80, { ms: 60, target: message });
  assert.equal(state(), '--');
  message.blur();
  drag(80, { ms: 60, target: message });
  assert.equal(state(), 'L-');
});

test('content that is not kept exists only while the drawer can be seen', async () => {
  render(<Page />);
  assert.ok(screen.getByText('sessions'));
  assert.equal(screen.queryByText('agent'), null);
  drag(-80, { ms: 60 });
  assert.ok(screen.getByText('agent'));
  fireEvent.click(document.querySelector('[aria-label="close right"]')!);
  assert.equal(state(), '--');
  await waitFor(() => assert.equal(screen.queryByText('agent'), null));
});
