import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeLocalMessage } from './useChatSessionState';

/*
 * The app writes its own rows - "Retrying the last turn.", socket failures,
 * recovery warnings - with `addMessage`. They are records about the run, not
 * prose from the agent, so they must reach the transcript as notices; mapping
 * them to `text` gave them the assistant row and the markdown renderer.
 */

test('a local system message becomes a notice with its level', () => {
  const notice = normalizeLocalMessage({
    type: 'system',
    isSystemNotice: true,
    noticeLevel: 'warning',
    content: 'Retrying the last turn.',
    timestamp: new Date('2026-01-01T00:00:00Z'),
  }, 'session');

  assert.equal(notice.kind, 'system_notice');
  assert.equal(notice.level, 'warning');
  assert.equal(notice.content, 'Retrying the last turn.');
  assert.equal(notice.role, undefined, 'a notice is not an assistant turn');
});

test('a local error stays an error row', () => {
  const failure = normalizeLocalMessage({
    type: 'error',
    content: 'Not sent: the chat socket is not connected.',
    timestamp: new Date('2026-01-01T00:00:00Z'),
  }, 'session');

  assert.equal(failure.kind, 'error');
  assert.equal(failure.content, 'Not sent: the chat socket is not connected.');
});

test('a local user message is still the user turn', () => {
  const turn = normalizeLocalMessage({ type: 'user', content: 'hello', timestamp: new Date('2026-01-01T00:00:00Z') }, 'session');
  assert.equal(turn.kind, 'text');
  assert.equal(turn.role, 'user');
});
