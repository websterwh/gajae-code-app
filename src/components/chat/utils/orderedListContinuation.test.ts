import assert from 'node:assert/strict';
import test from 'node:test';

import { orderedListContinuation } from './orderedListContinuation';

const atEnd = (value: string) => orderedListContinuation(value, value.length, value.length);

test('continues ordered lists, preserving indentation and delimiter', () => {
  assert.deepEqual(atEnd('1. First'), { start: 8, end: 8, text: '\n2. ' });
  assert.equal(atEnd('1. First\n2. Second')?.text, '\n3. ');
  assert.equal(atEnd('  9) Item')?.text, '\n  10) ');
});

test('empty list item exits the list', () => {
  assert.deepEqual(atEnd('1. First\n2. '), { start: 9, end: 12, text: '' });
  assert.deepEqual(atEnd('1. '), { start: 0, end: 3, text: '' });
});

test('a bare typed number starts or continues a list', () => {
  assert.deepEqual(atEnd('1.'), { start: 2, end: 2, text: '\n2. ' });
  assert.equal(atEnd('  9)')?.text, '\n  10) ');
  assert.equal(atEnd('1. First\n2.')?.text, '\n3. ');
});

test('does not continue prose, fenced code, selected text or edits within a line', () => {
  assert.equal(atEnd('Version 1. First'), null);
  assert.equal(atEnd('1.23'), null);
  assert.equal(atEnd('```js\n1. code'), null);
  assert.equal(atEnd('```js\ncode\n```\n1. First')?.text, '\n2. ');
  assert.equal(orderedListContinuation('1. First', 4, 4), null);
  assert.equal(orderedListContinuation('1. First', 3, 8), null);
  assert.equal(orderedListContinuation('1. First\nplain', 8, 8)?.text, '\n2. ');
});
