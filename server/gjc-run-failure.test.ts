import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyGjcRunFailure,
  gjcRunFailure,
  isGjcRunFailureKind,
  providerSignInLabel,
  signInExpiredMessage,
  GJC_AUTH_FAILED_CODE,
  GJC_RETRY_UNAVAILABLE_CODE,
  GJC_RUN_FAILED_CODE,
  GJC_SESSION_BUSY_CODE,
  GJC_TRANSCRIPT_OWNER_CODE,
  GJC_USAGE_LIMIT_CODE,
} from './gjc-run-failure.js';

test('a usage-limit failure is classified as its own cause', () => {
  assert.equal(classifyGjcRunFailure("You've hit your usage limit. Resets at 5pm."), 'usage_limit');
  assert.equal(classifyGjcRunFailure('429 rate limit exceeded'), 'usage_limit');
  assert.equal(classifyGjcRunFailure('Your credit balance is too low'), 'usage_limit');
});

test('an authentication failure is classified separately', () => {
  assert.equal(classifyGjcRunFailure('401 Unauthorized: invalid api key'), 'auth');
  assert.equal(classifyGjcRunFailure('Please sign in again'), 'auth');
});

test('a credential failure names the provider sign-in people can recognize', () => {
  assert.equal(providerSignInLabel('anthropic'), 'Claude');
  assert.equal(providerSignInLabel('openai-codex'), 'ChatGPT');
  assert.equal(providerSignInLabel('unknown-provider'), 'Unknown Provider');
  assert.equal(providerSignInLabel(undefined), 'provider');
  assert.match(signInExpiredMessage('anthropic'), /Claude sign-in expired/);
  assert.match(signInExpiredMessage('anthropic'), /Sign in again/);
});

test('a transcript owned by another user is its own cause, not a worker failure', () => {
  assert.equal(
    classifyGjcRunFailure('SessionAppendPersistenceError: Owner-only security rejected /root/.gjc/agent/sessions/x.jsonl: owner_mismatch'),
    'transcript_owner',
  );
  assert.equal(gjcRunFailure('transcript_owner').code, GJC_TRANSCRIPT_OWNER_CODE);
  assert.match(gjcRunFailure('transcript_owner').message, /belongs to another user/);
});

test('a session already held by another job says to wait for it', () => {
  assert.equal(
    classifyGjcRunFailure('Cannot construct session "01a214c7": the endpoint id is already held by another live async job manager'),
    'session_busy',
  );
  assert.equal(gjcRunFailure('session_busy').code, GJC_SESSION_BUSY_CODE);
  assert.match(gjcRunFailure('session_busy').message, /already running in another job/);
});

test('a retry with nothing to continue tells the user to send a new message', () => {
  assert.equal(classifyGjcRunFailure('There is no failed or interrupted turn to retry.'), 'retry_unavailable');
  assert.equal(
    classifyGjcRunFailure('The retry did not start: this turn could not be continued. Send a new message instead.'),
    'retry_unavailable',
  );
  assert.equal(gjcRunFailure('retry_unavailable').code, GJC_RETRY_UNAVAILABLE_CODE);
  assert.match(gjcRunFailure('retry_unavailable').message, /Send a new message/);
});

test('only known failure kinds are accepted from a worker payload', () => {
  for (const kind of ['usage_limit', 'auth', 'session_busy', 'transcript_owner', 'retry_unavailable'] as const) {
    assert.equal(isGjcRunFailureKind(kind), true, kind);
  }
  for (const value of ['worker_failed', '', 1, null, undefined]) assert.equal(isGjcRunFailureKind(value), false, String(value));
});

test('an unclassified failure stays the run, never the worker', () => {
  assert.equal(classifyGjcRunFailure('tool crashed'), null);
  assert.equal(classifyGjcRunFailure(undefined), null);
  assert.deepEqual(gjcRunFailure(null), { code: GJC_RUN_FAILED_CODE, message: 'GJC run failed.' });
});

test('each classified cause maps to a fixed sentence and code', () => {
  assert.equal(gjcRunFailure('usage_limit').code, GJC_USAGE_LIMIT_CODE);
  assert.match(gjcRunFailure('usage_limit').message, /usage limit/);
  assert.equal(gjcRunFailure('auth').code, GJC_AUTH_FAILED_CODE);
  assert.match(gjcRunFailure('auth').message, /sign-in/i);
});


test('context overflow and compaction errors have actionable fixed messages', () => {
  assert.equal(classifyGjcRunFailure('context_length_exceeded'), 'context_overflow');
  assert.equal(classifyGjcRunFailure('SessionContextTooLargeError: context exceeds cap'), 'context_overflow');
  assert.equal(classifyGjcRunFailure('Compaction failed: no available model'), 'compaction_failed');
  assert.match(gjcRunFailure('context_overflow').message, /larger-context model/);
  assert.equal(isGjcRunFailureKind('compaction_failed'), true);
});
