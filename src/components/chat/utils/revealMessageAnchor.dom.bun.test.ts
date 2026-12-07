import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flashTreeMessageBubble, revealMessageAnchor } from './revealMessageAnchor';

test('message navigation waits for history before beginning DOM retries', async () => {
  let finish!: () => void;
  let waits = 0; let scrolled = 0; let handedOff = 0;
  const root = document.createElement('div');
  root.addEventListener('chat:message-navigation', () => { assert.equal(scrolled, 1); handedOff++; });
  const navigation = revealMessageAnchor({ load: () => new Promise<void>(resolve => { finish = resolve; }), root: () => root, selector: '[data-message-anchor="first"]', isCurrent: () => true, wait: async () => { waits++; } });
  await Promise.resolve();
  assert.equal(waits, 0, 'network loading does not consume the render retry budget');
  const target = document.createElement('div'); target.dataset.messageAnchor = 'first';
  target.scrollIntoView = (options) => {
    assert.deepEqual(options, { block: 'center', behavior: 'instant' }, 'the jump completes without waiting for browser animation frames');
    scrolled++;
  }; root.append(target);
  finish();
  assert.equal(await navigation, target); assert.equal(scrolled, 1); assert.equal(handedOff, 1);
});

test('switching sessions during history loading prevents a late jump into the new session', async () => {
  let current = true; let finish!: () => void;
  const navigation = revealMessageAnchor({ load: () => new Promise<void>(resolve => { finish = resolve; }), root: () => { throw new Error('must not inspect the next session'); }, selector: '[data-message-anchor]', isCurrent: () => current });
  current = false; finish(); assert.equal(await navigation, null);
});


test('tree highlight only marks the message bubble, not the full-width row', () => {
  const row = document.createElement('div');
  row.dataset.messageAnchor = 'prompt';
  const bubble = document.createElement('div');
  bubble.dataset.messageHighlightTarget = '';
  const controls = document.createElement('div');
  row.append(bubble, controls);
  flashTreeMessageBubble(row);
  assert.ok(bubble.classList.contains('tree-message-highlight-flash'));
  assert.equal(row.classList.contains('tree-message-highlight-flash'), false);
  assert.equal(controls.classList.contains('tree-message-highlight-flash'), false);
});
