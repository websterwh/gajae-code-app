import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import InteractiveBrowser from './InteractiveBrowser';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });
// Existing fixtures describe the remote page, not the wire transport. Push
// their frame state over a test-only stream and stop it on unmount/abort.
function renderBrowser(element: Parameters<typeof render>[0]) {
  const fixture = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (!url.includes('/stream')) return fixture(input, init);
    const path = url.replace('/stream', '/frame');
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;
    let pending = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const tick = async () => {
          if (pending || cancelled) return;
          pending = true;
          try {
            const result = await fixture(path, init);
            const data = await result.json();
            if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(data) + '\n'));
          } finally { pending = false; }
        };
        const stop = () => { cancelled = true; clearInterval(timer); };
        init?.signal?.addEventListener('abort', stop, { once: true });
        void tick();
        timer = setInterval(() => { void tick(); }, 35);
      },
      cancel() { cancelled = true; clearInterval(timer); },
    });
    return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } });
  }) as typeof fetch;
  return render(element);
}
const state = { sessionId: 'qa', activeTabId: 'target', tabs: [{ id: 'target', title: 'QA', url: 'https://example.org/', loading: false, canGoBack: false, canGoForward: false }], binding: { windowEpoch: 'epoch', documentEpoch: 1, origin: null }, profileMode: 'persistent' };

test('failed startup stops the opening indicator and offers retry', async () => {
  let attempts = 0;
  globalThis.fetch = (async input => {
    if (String(input).endsWith('/open')) {
      attempts++;
      return attempts === 1 ? Response.json({ error: 'Chromium sandbox initialization failed' }, { status: 501 }) : Response.json(state);
    }
    return Response.json({ state, image: 'fixture', width: 1280, height: 800 });
  }) as typeof fetch;
  renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /sandbox/));
  assert.equal(screen.queryByText('Opening Chromium…'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Retry opening browser' }));
  await waitFor(() => assert.ok(screen.getByRole('img', { name: 'Interactive Chromium page' })));
  assert.equal(attempts, 2);
  assert.equal(screen.queryByRole('alert'), null);
});

test('failed text input is retained for review and retry', async () => {
  let inputAttempts = 0;
  globalThis.fetch = (async (input, init = {}) => {
    if (String(input).endsWith('/input')) {
      inputAttempts++;
      assert.match(String(init.body), /keep this text/);
      return inputAttempts === 1 ? Response.json({ error: 'browser_document_changed' }, { status: 409 }) : Response.json(state);
    }
    return Response.json(String(input).endsWith('/frame') ? { state, image: 'fixture', width: 1280, height: 800 } : state);
  }) as typeof fetch;
  renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  await waitFor(() => assert.ok(screen.getByRole('img', { name: 'Interactive Chromium page' })));
  fireEvent.click(screen.getByRole('button', { name: 'Keyboard controls' }));
  const field = screen.getByLabelText('Type into focused browser field') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'keep this text' } });
  fireEvent.submit(field.closest('form')!);
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /document_changed/));
  assert.equal(field.value, 'keep this text');
  fireEvent.submit(field.closest('form')!);
  await waitFor(() => assert.equal(field.value, ''));
  assert.equal(inputAttempts, 2);
});

test('reopened pages and history navigation synchronize the address field', async () => {
  let destination = 'https://example.org/';
  globalThis.fetch = (async (input, init = {}) => {
    if (String(input).endsWith('/command')) {
      const { command } = JSON.parse(String(init.body));
      destination = command.action === 'back' ? 'about:blank' : command.action === 'forward' ? 'https://example.org/' : command.url ?? destination;
    }
    const current = { ...state, tabs: [{ ...state.tabs[0], url: destination, canGoBack: true, canGoForward: true }] };
    return Response.json(String(input).endsWith('/frame') ? { state: current, image: 'fixture', width: 1280, height: 800 } : current);
  }) as typeof fetch;
  renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  const address = screen.getByLabelText('Browser address') as HTMLInputElement;
  await waitFor(() => assert.equal(address.value, 'https://example.org/'));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await waitFor(() => assert.equal(address.value, ''));
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  await waitFor(() => assert.equal(address.value, 'https://example.org/'));
  fireEvent.change(address, { target: { value: 'https://example.net/' } });
  fireEvent.submit(address.closest('form')!);
  await waitFor(() => assert.equal(address.value, 'https://example.net/'));
  assert.equal(address.value, 'https://example.net/');
});

test('frame refreshes and delayed navigation cannot replace a newer address edit', async () => {
  let resolveNavigation: ((response: Response) => void) | undefined;
  globalThis.fetch = (async (input) => {
    if (String(input).endsWith('/command')) return new Promise<Response>(resolve => { resolveNavigation = resolve; });
    return Response.json(String(input).endsWith('/frame') ? { state, image: 'fixture', width: 1280, height: 800 } : state);
  }) as typeof fetch;
  renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  await waitFor(() => assert.ok(screen.getByRole('img', { name: 'Interactive Chromium page' })));
  const address = screen.getByLabelText('Browser address') as HTMLInputElement;
  fireEvent.change(address, { target: { value: 'https://example.org/' } });
  fireEvent.click(screen.getByRole('button', { name: 'Keyboard controls' }));
  fireEvent.click(screen.getByRole('button', { name: 'Tab' }));
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Go' }).hasAttribute('disabled'), false));
  assert.equal(address.value, 'https://example.org/');
  fireEvent.submit(address.closest('form')!);
  await waitFor(() => assert.ok(resolveNavigation));
  fireEvent.change(address, { target: { value: 'https://example.net/new-draft' } });
  resolveNavigation!(Response.json(state));
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Go' }).hasAttribute('disabled'), false));
  assert.equal(address.value, 'https://example.net/new-draft');
});

test('the new-tab landing opens websites and searches without exposing typing controls', async () => {
  const destinations: string[] = [];
  let currentUrl = 'about:blank';
  globalThis.fetch = (async (input, init = {}) => {
    if (String(input).endsWith('/command')) { currentUrl = JSON.parse(String(init.body)).command.url; destinations.push(currentUrl); }
    const current = { ...state, tabs: [{ ...state.tabs[0], url: currentUrl }] };
    return Response.json(String(input).endsWith('/frame') ? { state: current, image: 'fixture', width: 1280, height: 800 } : current);
  }) as typeof fetch;
  renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Browse the web' })));
  assert.equal(screen.queryByLabelText('Type into focused browser field'), null);
  const search = screen.getByLabelText('Search the web or enter a URL');
  fireEvent.change(search, { target: { value: 'example.org' } });
  fireEvent.submit(search.closest('form')!);
  await waitFor(() => assert.equal(destinations[0], 'https://example.org'));
  await waitFor(() => assert.ok(screen.getByRole('img', { name: 'Interactive Chromium page' })));
  fireEvent.click(screen.getByRole('button', { name: 'New tab page' }));
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Browse the web' })));
  fireEvent.change(screen.getByLabelText('Search the web or enter a URL'), { target: { value: 'browser design' } });
  fireEvent.submit(screen.getByLabelText('Search the web or enter a URL').closest('form')!);
  await waitFor(() => assert.equal(destinations.at(-1), 'https://duckduckgo.com/?q=browser%20design'));
});


test('panel resize requests a matching Chromium viewport and clicks use frame dimensions', async () => {
  const originalObserver = globalThis.ResizeObserver;
  let resize: (() => void) | undefined;
  let observed: Element | undefined;
  class Observer {
    constructor(callback: () => void) { resize = callback; }
    observe(element: Element) { observed = element; }
    disconnect() {}
    unobserve() {}
  }
  globalThis.ResizeObserver = Observer as unknown as typeof ResizeObserver;
  const requests: string[] = [];
  let click: Record<string, unknown> | undefined;
  globalThis.fetch = (async (input, init = {}) => {
    const path = String(input);
    if (path.includes('/frame')) {
      requests.push(path);
      const query = new URL(path, 'http://localhost').searchParams;
      return Response.json({ state, image: 'fixture', width: Number(query.get('width')) || 1280, height: Number(query.get('height')) || 800 });
    }
    if (path.endsWith('/input')) click = JSON.parse(String(init.body)).input;
    return Response.json(state);
  }) as typeof fetch;
  try {
    renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
    await waitFor(() => assert.ok(screen.getByRole('img', { name: 'Interactive Chromium page' })));
    assert.ok(observed && resize);
    observed.getBoundingClientRect = () => ({ width: 400, height: 650 }) as DOMRect;
    resize();
    await waitFor(() => assert.ok(requests.some(path => path.endsWith('/frame?width=400&height=650'))));
    const image = screen.getByRole('img', { name: 'Interactive Chromium page' });
    image.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 650 }) as DOMRect;
    fireEvent.click(image, { clientX: 200, clientY: 600 });
    await waitFor(() => assert.deepEqual(click, { kind: 'click', x: 200, y: 600, viewport: { width: 400, height: 650 } }));
    observed.getBoundingClientRect = () => ({ width: 1000, height: 500 }) as DOMRect;
    resize();
    await waitFor(() => assert.ok(requests.some(path => path.endsWith('/frame?width=1000&height=500'))));
  } finally { cleanup(); globalThis.ResizeObserver = originalObserver; }
});

test('a stale viewport input resynchronizes without replaying the click or displaying the raw error', async () => {
  let attempts = 0;
  let frames = 0;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.endsWith('/input')) {
      attempts++;
      return Response.json({ error: 'browser_viewport_changed' }, { status: 409 });
    }
    if (url.includes('/frame')) {
      frames++;
      return Response.json({ state, image: 'fixture', width: 1280, height: 800 });
    }
    return Response.json(state);
  }) as typeof fetch;
  renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  const image = await screen.findByRole('img', { name: 'Interactive Chromium page' });
  image.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 800 }) as DOMRect;
  fireEvent.click(image, { clientX: 100, clientY: 100 });
  await waitFor(() => assert.ok(attempts === 1 && frames >= 2));
  await waitFor(() => assert.equal(screen.queryByRole('progressbar'), null));
  assert.equal(screen.queryByRole('alert'), null);
  assert.equal(attempts, 1);
});

test('focused remote page forwards ordinary typing and editing keys in order', async () => {
  const inputs: unknown[] = [];
  globalThis.fetch = (async (input, init = {}) => {
    if (String(input).endsWith('/input')) inputs.push(JSON.parse(String(init.body)).input);
    return Response.json(String(input).includes('/frame') ? { state, image: 'fixture', width: 1280, height: 800 } : state);
  }) as typeof fetch;
  renderBrowser(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  const image = await screen.findByRole('img', { name: 'Interactive Chromium page' });
  fireEvent.keyDown(image, { key: 'a' });
  fireEvent.keyDown(image, { key: 'b' });
  fireEvent.keyDown(image, { key: 'Backspace' });
  await waitFor(() => assert.deepEqual(inputs, [{ kind: 'text', text: 'a' }, { kind: 'text', text: 'b' }, { kind: 'key', key: 'Backspace' }]));
});
