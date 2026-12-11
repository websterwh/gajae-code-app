import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import {
  oauthFailureForCode,
  parseOAuthAttempt,
  parseOAuthProvider,
  safeOAuthAuthorizationUrl,
  shouldApplyOAuthAttempt,
} from '../hooks/useOAuthLogin';
import { shouldDisplayOAuthAuthorizationLink } from '../OAuthLoginDialog';


test('OAuth authorization URLs allow only absolute HTTPS origins', () => {
  assert.equal(safeOAuthAuthorizationUrl('https://login.example.test/authorize'), 'https://login.example.test/authorize');
  assert.equal(safeOAuthAuthorizationUrl('http://login.example.test/authorize'), null);
  assert.equal(safeOAuthAuthorizationUrl('javascript:alert(1)'), null);
  assert.equal(safeOAuthAuthorizationUrl('/relative/callback'), null);
});

test('OAuth frame parsing accepts safe state and excludes unsafe authorization URLs', () => {
  assert.deepEqual(parseOAuthProvider({
    id: 'openai-codex',
    name: 'ChatGPT Plus/Pro',
    available: true,
    authenticated: false,
  }), {
    id: 'openai-codex',
    name: 'ChatGPT Plus/Pro',
    available: true,
    authenticated: false,
  });

  assert.deepEqual(parseOAuthAttempt({
    attemptId: 'oauth-attempt-1',
    providerId: 'openai-codex',
    phase: 'awaiting_input',
    authorizationUrl: 'javascript:alert(1)',
    instruction: 'Paste the redirect code.',
    valueKind: 'password',
    password: true,
  }), {
    attemptId: 'oauth-attempt-1',
    providerId: 'openai-codex',
    phase: 'awaiting_input',
    instruction: 'Paste the redirect code.',
    valueKind: 'password',
    password: true,
  });

  assert.deepEqual(parseOAuthAttempt({
    attemptId: 'oauth-attempt-2',
    providerId: 'github-copilot',
    phase: 'awaiting_input',
    valueKind: 'prompt',
    promptMessage: 'GitHub Enterprise URL/domain (blank for github.com)',
    promptPlaceholder: 'company.ghe.com',
    allowEmpty: true,
  }), {
    attemptId: 'oauth-attempt-2',
    providerId: 'github-copilot',
    phase: 'awaiting_input',
    valueKind: 'prompt',
    promptMessage: 'GitHub Enterprise URL/domain (blank for github.com)',
    promptPlaceholder: 'company.ghe.com',
    allowEmpty: true,
  });

  assert.equal(parseOAuthAttempt({
    attemptId: 'oauth-attempt-1',
    providerId: 'openai-codex',
    phase: 'unknown-phase',
  }), null);
});

test('provider sign-in link remains visible while manual input is requested', () => {
  const authorizationUrl = 'https://login.example.test/authorize';
  const baseAttempt = {
    attemptId: 'oauth-attempt-1',
    providerId: 'openai-codex',
    authorizationUrl,
  } as const;

  assert.equal(shouldDisplayOAuthAuthorizationLink({ ...baseAttempt, phase: 'awaiting_browser' }), true);
  assert.equal(shouldDisplayOAuthAuthorizationLink({ ...baseAttempt, phase: 'awaiting_input' }), true);
  assert.equal(shouldDisplayOAuthAuthorizationLink({ ...baseAttempt, phase: 'persisting' }), false);
  assert.equal(shouldDisplayOAuthAuthorizationLink({
    attemptId: baseAttempt.attemptId,
    providerId: baseAttempt.providerId,
    phase: 'awaiting_input',
  }), false);
});

test('delayed OAuth responses cannot roll back completed login or replace a current attempt', () => {
  const attempt = { attemptId: 'oauth-a', providerId: 'openai-codex' } as const;
  const previous = { ...attempt, phase: 'completed' } as const;
  assert.equal(shouldApplyOAuthAttempt(previous, { ...attempt, phase: 'persisting' }), false);
  assert.equal(shouldApplyOAuthAttempt(previous, { ...attempt, phase: 'awaiting_input' }), false);
  assert.equal(shouldApplyOAuthAttempt(previous, { ...attempt, phase: 'completed' }), true);
  assert.equal(shouldApplyOAuthAttempt({ ...attempt, phase: 'persisting' }, {
    attemptId: 'oauth-previous', providerId: 'openai-codex', phase: 'completed',
  }), false);
  assert.equal(shouldApplyOAuthAttempt(null, { ...attempt, phase: 'starting' }), true);
});

test('OAuth failure messages distinguish disconnect, invalid callback and provider timeout', () => {
  assert.match(oauthFailureForCode('oauth_disconnected').message, /Connection lost/);
  assert.match(oauthFailureForCode('oauth_model_refresh_failed').message, /Sign-in was saved/);
  assert.match(oauthFailureForCode('oauth_browser_open_failed').message, /Open sign-in link/);
  assert.match(oauthFailureForCode('oauth_callback_invalid').message, /no authorization code/);
  assert.match(oauthFailureForCode('oauth_callback_port_unavailable').message, /headless\/device/);
  assert.match(oauthFailureForCode('oauth_token_exchange_failed').message, /new callback URL/);
  assert.match(oauthFailureForCode('oauth_timed_out').message, /Sign-in timed out/);
  assert.equal(oauthFailureForCode('raw-provider-error').code, 'oauth_failed');
});

test('a state mismatch tells the person to use the newest link', () => {
  const failure = oauthFailureForCode('oauth_state_mismatch');
  assert.equal(failure.code, 'oauth_state_mismatch');
  assert.match(failure.message, /earlier sign-in attempt/);
  assert.match(failure.message, /link shown now/);
});

test('OAuth terminal failures expose safe retry messages without raw provider errors', () => {
  for (const code of ['oauth_login_failed', 'raw-provider-error']) {
    const failure = oauthFailureForCode(code);
    assert.equal(failure.code, 'oauth_failed');
    assert.match(failure.message, /Try again/);
    assert.doesNotMatch(failure.message, /raw-provider-error/);
  }
});
test('OAuth sign-in does not depend on the archived Tauri shell', async () => {
  const [packageJsonText, systemRoutesText] = await Promise.all([
    readFile('package.json', 'utf8'),
    readFile('server/routes/system.js', 'utf8'),
  ]);
  const packageJson = JSON.parse(packageJsonText) as { dependencies: Record<string, string> };

  // The standalone shell and its Rust source live on archive/standalone-builds.
  // Keep checking the app-side contract without requiring archived source.
  assert.equal('@tauri-apps/plugin-shell' in packageJson.dependencies, false);
  assert.match(systemRoutesText, /router\.post\('\/open-url'/);
});
