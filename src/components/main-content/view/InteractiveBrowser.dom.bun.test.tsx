import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import InteractiveBrowser from './InteractiveBrowser';

afterEach(cleanup);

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

test('Google home and search URLs use its iframe-compatible variant without weakening other site policies', () => {
  render(<InteractiveBrowser sessionId="qa" onClose={() => {}} />);
  navigate('google.com');
  assert.equal(embedded().getAttribute('src'), 'https://www.google.com/webhp?igu=1');
  assert.equal(address().value, 'https://www.google.com/webhp?igu=1');
  navigate('https://www.google.com/');
  assert.equal(embedded().getAttribute('src'), 'https://www.google.com/webhp?igu=1');
  navigate('http://google.com/');
  assert.equal(embedded().getAttribute('src'), 'https://www.google.com/webhp?igu=1');
  navigate('https://google.com/search?q=hello%20world');
  assert.equal(embedded().getAttribute('src'), 'https://www.google.com/search?q=hello+world&igu=1');
  navigate('https://mail.google.com/');
  assert.equal(embedded().getAttribute('src'), 'https://mail.google.com/');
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
  fireEvent.click(screen.getByRole('button', { name: 'New tab page' }));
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
