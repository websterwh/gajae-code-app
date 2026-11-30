import assert from 'node:assert/strict';
import test from 'node:test';

import { renderLoginPage, safeReturnTo } from './login-page.js';

test('only a same-app path survives as a post-sign-in destination', () => {
  assert.equal(safeReturnTo('/session/abc?tab=1'), '/session/abc?tab=1');
  assert.equal(safeReturnTo('/'), '/');
  for (const hostile of ['https://evil.example/', '//evil.example/x', '/\\evil.example/x', '/\t/evil.example/x', '/login', '', undefined, 42]) {
    assert.equal(safeReturnTo(hostile), '/');
  }
});

test('the page renders the provider action and the password form it was given', () => {
  const full = renderLoginPage({ returnTo: '/session/abc', sso: true, local: true });
  assert.match(full, /Continue with single sign-on/u);
  assert.match(full, /\/api\/auth\/oidc\/start\?returnTo=%2Fsession%2Fabc/u);
  assert.match(full, /id="local-form"/u);
  assert.match(full, /\/api\/auth\/local\/login/u);

  const ssoOnly = renderLoginPage({ returnTo: '/', sso: true, local: false });
  assert.match(ssoOnly, /Continue with single sign-on/u);
  assert.doesNotMatch(ssoOnly, /id="local-form"/u);

  const passwordOnly = renderLoginPage({ returnTo: '/', sso: false, local: true });
  assert.doesNotMatch(passwordOnly, /Continue with single sign-on/u);
  assert.match(passwordOnly, /id="local-form"/u);
});

test('the destination cannot break out of the inline script', () => {
  const page = renderLoginPage({ returnTo: '/a</script><script>alert(1)</script>', sso: true, local: true });
  assert.doesNotMatch(page, /<\/script><script>alert/u);
  assert.match(page, /\\u003c\/script>/u);
});
