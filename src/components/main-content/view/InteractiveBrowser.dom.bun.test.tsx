import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import InteractiveBrowser from './InteractiveBrowser';

afterEach(() => {
  cleanup();
  sessionStorage.removeItem('gajae-native-browser-tabs-v1');
  const nativeScope = window as Window & { __GAJAE_REMOTE_NATIVE__?: boolean; __GAJAE_NATIVE_BROWSER_TOKEN__?: string };
  delete nativeScope.__GAJAE_REMOTE_NATIVE__;
  delete nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__;
});

function embedded() { return screen.getByTitle('Embedded webpage') as HTMLIFrameElement; }
function address() { return screen.getByLabelText('Browser address') as HTMLInputElement; }
function navigate(value: string) {
  fireEvent.change(address(), { target: { value } });
  fireEvent.submit(address().closest('form')!);
}

test('new tab is blank, with search and address entry only in the top toolbar', () => {
  render(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  assert.equal(screen.queryByTitle('Embedded webpage'), null);
  assert.equal(address().value, '');
  assert.equal(screen.queryByText('Browse the web'), null);
  assert.equal(screen.queryByText('Wikipedia'), null);
  assert.equal(screen.queryByText('GitHub'), null);
  assert.equal(screen.queryByLabelText('Search the web or enter a URL'), null);
  assert.equal(screen.queryByRole('img', { name: 'Interactive Chromium page' }), null);
});

test('websites are embedded directly, without any screenshot or streaming requests', () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (async () => { requests++; throw new Error('Browser must not fetch a screenshot'); }) as typeof fetch;
  try {
    render(<InteractiveBrowser sessionId="qa" initialUrl="https://example.org/start" onClose={() => {}} />);
    assert.equal(embedded().getAttribute('src'), 'https://example.org/start');
    fireEvent.load(embedded());
    assert.equal(requests, 0);
    navigate('example.net/path');
    assert.equal(embedded().getAttribute('src'), 'https://example.net/path');
    navigate('hello browser');
    assert.equal(embedded().getAttribute('src'), 'https://www.bing.com/search?q=hello%20browser');
    assert.equal(requests, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('navigation preserves requested websites without per-domain URL rewrites', () => {
  render(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  navigate('google.com');
  assert.equal(embedded().getAttribute('src'), 'https://google.com/');
  assert.equal(address().value, 'https://google.com/');
  navigate('https://www.google.com/');
  assert.equal(embedded().getAttribute('src'), 'https://www.google.com/');
  navigate('http://google.com/search?q=hello%20world');
  assert.equal(embedded().getAttribute('src'), 'http://google.com/search?q=hello%20world');
  navigate('https://mail.google.com/');
  assert.equal(embedded().getAttribute('src'), 'https://mail.google.com/');
  navigate('amazon.com');
  assert.equal(embedded().getAttribute('src'), 'https://amazon.com/');
  navigate('https://github.com/');
  assert.equal(embedded().getAttribute('src'), 'https://github.com/');
});

test('toolbar history, reload and blank new tab navigate embedded content', () => {
  render(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  navigate('https://example.org/');
  navigate('https://example.com/');
  assert.equal(embedded().getAttribute('src'), 'https://example.com/');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  assert.equal(embedded().getAttribute('src'), 'https://example.org/');
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
  assert.equal(embedded().getAttribute('src'), 'https://example.com/');
  const beforeReload = embedded();
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  assert.notEqual(embedded(), beforeReload);
  fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
  assert.equal(screen.queryByTitle('Embedded webpage'), null);
  assert.equal(address().value, '');
  assert.equal(screen.queryByRole('link', { name: 'Open website in new tab' }), null);
});

test('blocked-frame fallback opens the destination in another tab and avoids script URLs', () => {
  let closed = 0;
  render(<InteractiveBrowser sessionId="qa" onClose={() => { closed++; }} />);
  navigate('https://github.com/');
  const link = screen.getByRole('link', { name: 'Open website in new tab' });
  assert.equal(link.getAttribute('href'), 'https://github.com/');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.match(link.getAttribute('rel') ?? '', /noopener/);
  navigate('javascript:alert(1)');
  assert.equal(embedded().getAttribute('src'), 'https://www.bing.com/search?q=javascript%3Aalert(1)');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab' }));
  assert.equal(closed, 1);
});

test('switching and closing tabs retains their separate addresses and history', () => {
  render(<InteractiveBrowser sessionId="multi-tab" onClose={() => {}} />);
  navigate('example.org/start');
  navigate('example.org/next');
  fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
  assert.equal(address().value, '');
  navigate('example.net/other');
  assert.equal(embedded().getAttribute('src'), 'https://example.net/other');

  const first = screen.getByRole('tab', { name: /example\.org/u });
  fireEvent.click(first);
  assert.equal(address().value, 'https://example.org/next');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  assert.equal(address().value, 'https://example.org/start');

  const second = screen.getByRole('tab', { name: /example\.net/u });
  fireEvent.click(second);
  assert.equal(address().value, 'https://example.net/other');
  fireEvent.click(second.parentElement!.querySelector('[aria-label="Close tab"]')!);
  assert.equal(screen.getAllByRole('tab').length, 1);
  assert.equal(address().value, 'https://example.org/start');
});

test('repeated desktop launches open separate tabs even with the same destination', () => {
  const view = render(<InteractiveBrowser sessionId="launch" initialUrl="https://example.org/login" launchId={0} onClose={() => {}} />);
  assert.equal(screen.getAllByRole('tab').length, 1);
  view.rerender(<InteractiveBrowser sessionId="launch" initialUrl="https://example.org/login" launchId={1} onClose={() => {}} />);
  assert.equal(screen.getAllByRole('tab').length, 2);
  assert.equal(address().value, 'https://example.org/login');
  assert.equal(screen.getAllByRole('tab').filter(tab => tab.getAttribute('aria-selected') === 'true').length, 1);
});

test('an allowed native popup becomes a separate tab and foreign tab events are ignored', () => {
  const nativeScope = window as Window & { __GAJAE_REMOTE_NATIVE__?: boolean; __GAJAE_NATIVE_BROWSER_TOKEN__?: string };
  nativeScope.__GAJAE_REMOTE_NATIVE__ = true;
  nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__ = 'test-token';
  try {
    const view = render(<InteractiveBrowser sessionId="popup" onClose={() => {}} />);
    const sourceId = screen.getByRole('tab').getAttribute('data-browser-tab-id')!;
    act(() => {
      window.dispatchEvent(new CustomEvent('gajae-native-browser-state', {
        detail: { id: sourceId, kind: 'popup', url: 'https://example.org/login' },
      }));
    });
    assert.equal(screen.getAllByRole('tab').length, 2);
    assert.equal(address().value, 'https://example.org/login');
    act(() => {
      window.dispatchEvent(new CustomEvent('gajae-native-browser-state', {
        detail: { id: 'different:session:0', kind: 'popup', url: 'https://evil.example/' },
      }));
      window.dispatchEvent(new CustomEvent('gajae-native-browser-state', {
        detail: { id: sourceId, kind: 'popup', url: 'file:///private/secret' },
      }));
    });
    assert.equal(screen.getAllByRole('tab').length, 2);
    // Allow the component to dispose of the known native children while the
    // test still has its native bridge marker.
    view.unmount();
  } finally {
    delete nativeScope.__GAJAE_REMOTE_NATIVE__;
    delete nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__;
  }
});

test('native browser child is hidden during server restart and restored after reconnect', async () => {
  const nativeScope = window as Window & { __GAJAE_REMOTE_NATIVE__?: boolean; __GAJAE_NATIVE_BROWSER_TOKEN__?: string };
  nativeScope.__GAJAE_REMOTE_NATIVE__ = true;
  nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__ = 'test-token';
  const originalAssign = window.location.assign;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const requests: string[] = [];
  window.location.assign = ((value: string | URL) => { requests.push(String(value)); }) as typeof window.location.assign;
  HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 10, y: 10, left: 10, top: 10, right: 510, bottom: 500, width: 500, height: 490,
    toJSON: () => ({}),
  });
  try {
    const view = render(<InteractiveBrowser sessionId="restart-overlay" onClose={() => {}} />);
    navigate('example.org');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(requests.some(value => new URL(value).searchParams.get('action') === 'open'));

    window.dispatchEvent(new Event('gaja-server-draining'));
    assert.equal(new URL(requests.at(-1)!).searchParams.get('action'), 'hide');
    window.dispatchEvent(new Event('gaja-server-reconnected'));
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(new URL(requests.at(-1)!).searchParams.get('action'), 'bounds', 'the active child is restored after the overlay clears');
    view.unmount();
  } finally {
    window.location.assign = originalAssign;
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    delete nativeScope.__GAJAE_REMOTE_NATIVE__;
    delete nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__;
  }
});

test('OIDC pagehide preserves native tab identities and restores each tab history after return', () => {
  const nativeScope = window as Window & { __GAJAE_REMOTE_NATIVE__?: boolean; __GAJAE_NATIVE_BROWSER_TOKEN__?: string };
  nativeScope.__GAJAE_REMOTE_NATIVE__ = true;
  nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__ = 'test-token';

  const first = render(<InteractiveBrowser sessionId="oidc-persist" onClose={() => {}} />);
  navigate('example.org/start');
  navigate('example.org/second');
  fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
  navigate('example.net/other');
  const before = screen.getAllByRole('tab').map(tab => tab.getAttribute('data-browser-tab-id'));
  window.dispatchEvent(new Event('pagehide'));
  first.unmount();

  const returned = render(<InteractiveBrowser sessionId="oidc-persist" onClose={() => {}} />);
  assert.deepEqual(screen.getAllByRole('tab').map(tab => tab.getAttribute('data-browser-tab-id')), before);
  assert.equal(address().value, 'https://example.net/other');
  fireEvent.click(screen.getByRole('tab', { name: /example\.org/u }));
  assert.equal(address().value, 'https://example.org/second');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  act(() => {
    window.dispatchEvent(new CustomEvent('gajae-native-browser-state', {
      detail: { id: before[0], kind: 'loaded', url: 'https://example.org/start' },
    }));
  });
  assert.equal(address().value, 'https://example.org/start');
  returned.unmount();
});

test('keyboard selection moves between tabs and keeps the address synchronized', () => {
  render(<InteractiveBrowser sessionId="keyboard" onClose={() => {}} />);
  navigate('example.org');
  fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
  navigate('example.net');
  const tabs = screen.getAllByRole('tab');
  fireEvent.keyDown(tabs[1], { key: 'ArrowLeft' });
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  assert.equal(address().value, 'https://example.org/');
});
