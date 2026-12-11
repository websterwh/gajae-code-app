import assert from 'node:assert/strict';
import test from 'node:test';

import { nativeDesktopBrowserHref } from './remoteDesktopBrowser';

test('opens third-party websites using an unprivileged URL-only native bridge', () => {
  assert.equal(nativeDesktopBrowserHref('amazon.com'), 'gajae-desktop://browser?url=https%3A%2F%2Famazon.com%2F');
  assert.equal(nativeDesktopBrowserHref('https://google.com/search?q=hello'), 'gajae-desktop://browser?url=https%3A%2F%2Fgoogle.com%2Fsearch%3Fq%3Dhello');
});

test('refuses dangerous URLs and embedded credentials', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'https://a:secret@example.com/']) {
    assert.throws(() => nativeDesktopBrowserHref(url), /URL|Invalid/u);
  }
});
