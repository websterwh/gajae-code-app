import assert from 'node:assert/strict';
import test from 'node:test';

import { smoothVoiceLevel, VoiceDraftInsertion } from './voiceDraft';

test('speech replaces a selection in the middle and successive partials do not duplicate it', () => {
  const draft = new VoiceDraftInsertion();
  draft.anchor('Hello OLD friend', 6, 9);
  let next = draft.insert('Hello OLD friend', 'new');
  assert.equal(next.value, 'Hello new friend');
  next = draft.insert(next.value, 'new best');
  assert.equal(next.value, 'Hello new best friend');
  assert.equal(draft.reset(next.value), 'Hello OLD friend');
});

test('clicking during dictation commits existing words and redirects only subsequent words', () => {
  const draft = new VoiceDraftInsertion();
  draft.anchor('The end', 7);
  const first = draft.insert('The end', 'hello');
  assert.equal(first.value, 'The end hello');
  draft.anchor(first.value, 0, 0, true);
  const second = draft.insert(first.value, 'hello world');
  assert.equal(second.value, 'world The end hello');
  assert.equal(draft.insert(second.value, 'hello world again').value, 'world again The end hello');
});

test('speech preserves whitespace and an error restores only the uncommitted selected text', () => {
  const draft = new VoiceDraftInsertion();
  draft.anchor('one\n\ntwo', 5, 5);
  const next = draft.insert('one\n\ntwo', 'middle');
  assert.equal(next.value, 'one\n\nmiddle two');
  assert.equal(draft.reset(next.value), 'one\n\ntwo');
});

test('the meter preserves short speech peaks and smooths the release without changing sensitivity', () => {
  const attack = smoothVoiceLevel(0, 1, 16);
  const release = 1 - smoothVoiceLevel(1, 0, 16);
  assert.ok(attack > .9 && attack < 1);
  assert.ok(release > 0 && release < .25 && release < attack);
  assert.ok(smoothVoiceLevel(0, 1, 32) > .99);
  assert.ok(smoothVoiceLevel(1, 0, 250) < .03);
  assert.ok(Math.abs(smoothVoiceLevel(0, .4, 1000) - .4) < .001);
});
