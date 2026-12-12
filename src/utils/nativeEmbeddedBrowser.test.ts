import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nativeBrowserRequestUrl } from './nativeEmbeddedBrowser';

test('native URL bridge encodes only tab operation, token, URL and bounded placement', () => {
  const href = nativeBrowserRequestUrl('session/a:tab/2', 'open', 'token&=escaped', {
    url: 'https://example.com/path?a=1&b=two',
    bounds: { x: 12.5, y: 80, width: 480, height: 640 },
  });
  const request = new URL(href);
  assert.equal(request.protocol, 'gajae-desktop:');
  assert.equal(request.hostname, 'panel');
  assert.equal(request.searchParams.get('id'), 'session/a:tab/2');
  assert.equal(request.searchParams.get('token'), 'token&=escaped');
  assert.equal(request.searchParams.get('url'), 'https://example.com/path?a=1&b=two');
  assert.equal(request.searchParams.get('action'), 'open');
  assert.deepEqual(['x', 'y', 'width', 'height'].map(name => Number(request.searchParams.get(name))), [12.5, 80, 480, 640]);
});
