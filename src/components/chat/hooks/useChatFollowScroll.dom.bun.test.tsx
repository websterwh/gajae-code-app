import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useCallback, useRef, useState } from 'react';

import { useChatFollowScroll } from './useChatFollowScroll';

type ObserverEntry = { callback: ResizeObserverCallback; targets: Set<Element> };

const observers: ObserverEntry[] = [];
const NativeResizeObserver = globalThis.ResizeObserver;

class TestResizeObserver {
  private readonly entry: ObserverEntry;

  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, targets: new Set() };
    observers.push(this.entry);
  }

  observe(target: Element) {
    this.entry.targets.add(target);
  }

  unobserve(target: Element) {
    this.entry.targets.delete(target);
  }

  disconnect() {
    this.entry.targets.clear();
  }
}

globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;

function notifyResize(target: Element) {
  for (const observer of observers) {
    if (observer.targets.has(target)) observer.callback([], {} as ResizeObserver);
  }
}

function Harness({ mounted = true, commitSync = false }: { mounted?: boolean; commitSync?: boolean }) {
  const [height, setHeight] = useState(200);
  const heightRef = useRef(height);
  heightRef.current = height;
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const follow = useChatFollowScroll({ container, enabled: true, contentRevision: commitSync ? height : undefined });
  // Matches the production wiring: a stable callback ref, so React attaches and
  // detaches it with the pane instead of on every render.
  const attach = useCallback((node: HTMLDivElement | null) => {
    setContainer(node);
    if (!node) return;
    Object.defineProperties(node, {
      clientHeight: { configurable: true, get: () => 100 },
      clientWidth: { configurable: true, get: () => 300 },
      scrollHeight: { configurable: true, get: () => heightRef.current },
    });
  }, []);

  return (
    <>
      {mounted && (
        <div ref={attach} data-testid="container" style={{ height: 100, overflowY: 'auto' }}>
          <div data-testid="content" style={{ height }} />
        </div>
      )}
      <button onClick={() => setHeight((value) => value + 100)} type="button">grow</button>
      <button onClick={follow.scrollToBottom} type="button">bottom</button>
      <output data-testid="following">{String(follow.isFollowing)}</output>
    </>
  );
}

function setup(props: { mounted?: boolean; commitSync?: boolean } = {}) {
  const view = render(<Harness {...props} />);
  const grow = () => {
    act(() => {
      fireEvent.click(view.getByText('grow'));
      notifyResize(view.getByTestId('content'));
    });
  };
  const container = () => view.getByTestId('container') as HTMLDivElement;
  return { ...view, container, content: () => view.getByTestId('content'), grow };
}

function assertAtBottom(node: HTMLDivElement) {
  assert.ok(node.scrollHeight - node.scrollTop - node.clientHeight < 50);
}

afterEach(() => {
  cleanup();
  observers.length = 0;
});

test('follows content growth initially', () => {
  const { container, grow } = setup();
  grow();
  assertAtBottom(container());
});

test('wheel-up intent stops following future growth', () => {
  const { container, grow } = setup();
  container().scrollTop = 30;
  fireEvent.wheel(container(), { deltaY: -100 });
  grow();
  assert.equal(container().scrollTop, 30);
});

test('a wheel-up with nowhere to scroll keeps following', () => {
  const { container, grow } = setup();
  // A bounce, an overscroll or a short transcript reports the same negative
  // delta while scrollTop is already 0; that is not the reader leaving the tail.
  fireEvent.wheel(container(), { deltaY: -100 });
  grow();
  assertAtBottom(container());
});

test('scrolling to the bottom resumes following', () => {
  const { container, grow, getByTestId } = setup();
  container().scrollTop = 100;
  fireEvent.wheel(container(), { deltaY: -100 });
  container().scrollTop = 30;
  fireEvent.scroll(container());
  assert.equal(getByTestId('following').textContent, 'false');
  container().scrollTop = container().scrollHeight - container().clientHeight;
  fireEvent.scroll(container());
  assert.equal(getByTestId('following').textContent, 'true');
  grow();
  assertAtBottom(container());
});

test('scrollToBottom resumes following', () => {
  const { container, getByText, grow } = setup();
  fireEvent.wheel(container(), { deltaY: -100 });
  fireEvent.click(getByText('bottom'));
  grow();
  assertAtBottom(container());
});

test('a passive scroll away from the bottom does not stop following', () => {
  const { container, grow } = setup();
  container().scrollTop = 20;
  fireEvent.scroll(container());
  grow();
  assertAtBottom(container());
});

test('scrollbar interaction stops following growth', () => {
  const { container, grow } = setup();
  // The vertical scrollbar track lies past the client box.
  fireEvent.pointerDown(container(), { offsetX: 305 });
  container().scrollTop = 30;
  fireEvent.scroll(container());
  grow();
  assert.equal(container().scrollTop, 30);
});

test('a click on the pane gutter keeps following', () => {
  const { container, grow } = setup();
  fireEvent.pointerDown(container(), { offsetX: 12 });
  grow();
  assertAtBottom(container());
});

test('PageUp from a transcript child stops following', () => {
  const { container, content, grow } = setup();
  container().scrollTop = 30;
  fireEvent.keyDown(content(), { key: 'PageUp' });
  grow();
  assert.equal(container().scrollTop, 30);
});

test('a pane that mounts after the first render still follows growth', () => {
  // The landing view owns the viewport until the first message; the chat
  // interface itself is never remounted, so binding only at mount left every
  // later session without auto-scroll.
  const { container, grow, rerender } = setup({ mounted: false });
  act(() => rerender(<Harness mounted />));
  grow();
  assertAtBottom(container());
});

test('a foreground transcript commit pins before any resize notification', () => {
  const { container, getByText } = setup({ commitSync: true });
  container().scrollTop = 0;
  act(() => fireEvent.click(getByText('grow')));
  assertAtBottom(container());
});

test('a foreground transcript commit respects intentional reading position', () => {
  const { container, getByText } = setup({ commitSync: true });
  container().scrollTop = 30;
  fireEvent.wheel(container(), { deltaY: -100 });
  act(() => fireEvent.click(getByText('grow')));
  assert.equal(container().scrollTop, 30);
});

test('returning focus corrects the offset immediately rather than waiting two paints', () => {
  const { container, getByText } = setup();
  act(() => fireEvent.click(getByText('grow')));
  assert.equal(container().scrollTop, 0);
  act(() => { window.dispatchEvent(new Event('focus')); });
  assertAtBottom(container());
});

async function resumeVisibility() {
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  // The hook waits two frames for layout and any commit the tab deferred.
  for (let frame = 0; frame < 3; frame += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}

test('returning to the tab lands the tail after growth it never observed', async () => {
  const { container, getByText } = setup();
  // Background tabs coalesce paints, so this growth arrives without a resize
  // notification while the pane is away.
  act(() => fireEvent.click(getByText('grow')));
  assert.equal(container().scrollTop, 0);
  await resumeVisibility();
  assertAtBottom(container());
});

test('returning to the tab leaves a reader who left the tail in place', async () => {
  const { container, getByText } = setup();
  // A reader who left the tail is scrolled up first; the wheel then confirms
  // the intent at that position.
  container().scrollTop = 30;
  fireEvent.wheel(container(), { deltaY: -100 });
  act(() => fireEvent.click(getByText('grow')));
  await resumeVisibility();
  assert.equal(container().scrollTop, 30);
});

test('a remounted pane rebinds scroll intent and following', () => {
  const { container, grow, rerender } = setup();
  grow();
  act(() => rerender(<Harness mounted={false} />));
  act(() => rerender(<Harness mounted />));
  grow();
  assertAtBottom(container());
  container().scrollTop = 30;
  fireEvent.wheel(container(), { deltaY: -100 });
  grow();
  assert.equal(container().scrollTop, 30);
});

test('a small upward trackpad gesture immediately detaches even inside the old 50px threshold', () => {
  const { container, getByTestId, getByText, grow } = setup({ commitSync: true });
  const node = container();
  node.scrollTop = node.scrollHeight - node.clientHeight;
  fireEvent.scroll(node);
  fireEvent.wheel(node, { deltaY: -3 });
  // A delayed scroll event from the previous bottom pin is not user intent.
  fireEvent.scroll(node);
  node.scrollTop -= 3;
  fireEvent.scroll(node);
  assert.equal(getByTestId('following').textContent, 'false');
  const top = node.scrollTop;
  act(() => fireEvent.click(getByText('grow')));
  grow();
  act(() => window.dispatchEvent(new Event('focus')));
  assert.equal(node.scrollTop, top);
  node.scrollTop = node.scrollHeight - node.clientHeight;
  fireEvent.scroll(node);
  assert.equal(getByTestId('following').textContent, 'true');
});

test('a small upward gesture during focus settling cancels the pending tail pins', async () => {
  const { container, getByText, getByTestId } = setup();
  const node = container();
  act(() => window.dispatchEvent(new Event('focus')));
  // The test DOM does not clamp scrollTop like a real browser does.
  node.scrollTop = node.scrollHeight - node.clientHeight;
  fireEvent.wheel(node, { deltaY: -5 });
  node.scrollTop -= 5;
  fireEvent.scroll(node);
  const top = node.scrollTop;
  act(() => fireEvent.click(getByText('grow')));
  for (let frame = 0; frame < 3; frame += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  assert.equal(node.scrollTop, top);
  assert.equal(getByTestId('following').textContent, 'false');
});

after(() => {
  globalThis.ResizeObserver = NativeResizeObserver;
});

test('explicit message navigation cancels rearmed following before queued scroll and resize delivery', () => {
  const { container, grow, getByTestId } = setup({ commitSync: true });
  const node = container();
  node.scrollTop = 100;
  fireEvent.scroll(node);
  // A history replacement can restore the old tail before navigation runs.
  node.scrollTop = 30;
  act(() => node.dispatchEvent(new Event('chat:message-navigation')));
  fireEvent.scroll(node);
  assert.equal(getByTestId('following').textContent, 'false');
  grow();
  assert.equal(node.scrollTop, 30);
});

test('a tiny upward scroll still near the tail does not re-arm following on downward jitter', () => {
  const { container, getByTestId, grow } = setup({ commitSync: true });
  const node = container();
  node.scrollTop = node.scrollHeight - node.clientHeight;
  fireEvent.scroll(node);

  // Scroll up by 1px (still inside BOTTOM_THRESHOLD = 2) and jitter down 0.5px.
  fireEvent.wheel(node, { deltaY: -1 });
  node.scrollTop -= 1;
  fireEvent.scroll(node);
  node.scrollTop += 0.5;
  fireEvent.scroll(node);
  assert.equal(getByTestId('following').textContent, 'false');

  const top = node.scrollTop;
  grow();
  assert.equal(node.scrollTop, top);

  // An explicit downward wheel gesture back to the tail resumes following.
  fireEvent.wheel(node, { deltaY: 2 });
  node.scrollTop = node.scrollHeight - node.clientHeight;
  fireEvent.scroll(node);
  assert.equal(getByTestId('following').textContent, 'true');
});

test('shrinking the scroll container while following pins the latest message above the composer', () => {
  const { container } = setup();
  const node = container();
  node.scrollTop = 100;
  // Simulate a queued message card or growing composer shrinking the viewport
  // without changing the transcript content's own height.
  Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => 50 });
  act(() => notifyResize(node));
  assert.equal(node.scrollTop, node.scrollHeight);
});
