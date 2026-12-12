import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import '../../../i18n/config';

import SessionTreeDialog, { sessionTreePrompts, type SessionTreePrompt } from './SessionTreeDialog';

const prompts: SessionTreePrompt[] = [
  { anchor: 'message-user-1', content: 'fix the adb pairing flow', timestamp: '2026-11-29T10:00:00.000Z', position: 1 },
  { anchor: 'message-user-2', content: 'add a locale parity test', timestamp: '2026-11-29T10:05:00.000Z', position: 2 },
  { anchor: 'message-user-3', content: 'pair the device again', timestamp: '2026-11-29T10:10:00.000Z', position: 3 },
];

afterEach(cleanup);

function mount(initialQuery = '') {
  const picked: string[] = [];
  let closed = 0;
  render(createElement(SessionTreeDialog, {
    open: true,
    initialQuery,
    prompts,
    onClose: () => { closed += 1; },
    onSelect: (prompt: SessionTreePrompt) => { picked.push(prompt.anchor); },
  }));
  return { picked, closed: () => closed };
}

test('the list shows the oldest prompt first and filters as the user types', () => {
  mount();
  const options = screen.getAllByRole('option');
  assert.equal(options.length, 3);
  assert.match(options[0]!.textContent ?? '', /fix the adb pairing flow/);
  assert.match(options[2]!.textContent ?? '', /pair the device again/);

  fireEvent.change(screen.getByRole('textbox', { name: 'Filter prompts' }), { target: { value: 'PAIRING' } });
  const filtered = screen.getAllByRole('option');
  assert.equal(filtered.length, 1);
  assert.match(filtered[0]!.textContent ?? '', /fix the adb pairing flow/);

  fireEvent.change(screen.getByRole('textbox', { name: 'Filter prompts' }), { target: { value: 'zzz' } });
  assert.equal(screen.queryAllByRole('option').length, 0);
  assert.ok(screen.getByText('No prompts match that filter.'));
});

test('/tree <filter> opens with that filter already applied', () => {
  mount('adb');
  const options = screen.getAllByRole('option');
  assert.equal(options.length, 1);
  assert.match(options[0]!.textContent ?? '', /fix the adb pairing flow/);
});

test('Enter jumps to the highlighted prompt and closes the dialog', () => {
  const { picked, closed } = mount();
  const input = screen.getByRole('textbox', { name: 'Filter prompts' });

  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });

  assert.deepEqual(picked, ['message-user-2']);
  assert.equal(closed(), 1);
});

test('clicking a prompt jumps to it, and a filter with no match chooses nothing', () => {
  const { picked, closed } = mount();
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter prompts' }), { target: { value: 'device' } });
  fireEvent.click(screen.getByRole('option'));
  assert.deepEqual(picked, ['message-user-3']);
  assert.equal(closed(), 1);
});

test('only user prompts with rendered anchors are listed', () => {
  const messages = [
    { id: 'u1', type: 'user', content: 'hello there', timestamp: '2026-11-29T10:00:00.000Z' },
    { id: 'a1', type: 'assistant', content: 'hi', timestamp: '2026-11-29T10:00:01.000Z' },
    { id: 'u2', type: 'user', content: '   ', timestamp: '2026-11-29T10:00:02.000Z' },
    { id: 'u3', type: 'user', content: 'second prompt', timestamp: '2026-11-29T10:00:03.000Z' },
  ] as never[];
  const anchors = new Map<string, string>([['u1', 'message-user-u1'], ['u2', 'message-user-u2'], ['u3', 'message-user-u3']]);

  const result = sessionTreePrompts(messages, (message) => anchors.get(String(message.id)) ?? null);
  assert.deepEqual(result.map((prompt) => [prompt.position, prompt.content]), [[1, 'hello there'], [2, 'second prompt']]);
});


test('history loading stays in the dialog and newly loaded older prompts appear without reopening', () => {
  const props = { open: true, initialQuery: 'pairing', onClose: () => {}, onSelect: () => {} };
  const view = render(createElement(SessionTreeDialog, { ...props, prompts: prompts.slice(1), loading: true }));
  assert.ok(screen.getByRole('status'));
  assert.equal(screen.queryAllByRole('option').length, 0);
  view.rerender(createElement(SessionTreeDialog, { ...props, prompts, loading: false }));
  assert.equal(screen.queryByRole('status'), null);
  assert.match(screen.getByRole('option').textContent ?? '', /fix the adb pairing flow/);
});


test('large trees render a bounded initial list while filtering all loaded prompts', () => {
  const large = Array.from({ length: 250 }, (_, index) => ({
    anchor: `message-user-${index}`, content: index === 0 ? 'unique oldest prompt' : `prompt ${index}`, timestamp: 0, position: index + 1,
  }));
  render(createElement(SessionTreeDialog, { open: true, prompts: large, onSelect: () => {}, onClose: () => {} }));
  assert.equal(screen.getAllByRole('option').length, 100);
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter prompts' }), { target: { value: 'unique oldest' } });
  assert.equal(screen.getAllByRole('option').length, 1);
  assert.match(screen.getByRole('option').textContent ?? '', /unique oldest prompt/);
});


test('tree orders prompts by transcript position even when supplied newest first', () => {
  render(createElement(SessionTreeDialog, { open: true, prompts: [...prompts].reverse(), onSelect: () => {}, onClose: () => {} }));
  const options = screen.getAllByRole('option');
  assert.match(options[0]!.textContent ?? '', /^1fix the adb pairing flow/);
  assert.match(options[2]!.textContent ?? '', /^3pair the device again/);
});


test('prompt numbering stays ascending when timestamps tie or are out of order', () => {
  const shuffled = [{ ...prompts[2]!, timestamp: 0 }, { ...prompts[0]!, timestamp: 100 }, { ...prompts[1]!, timestamp: 100 }];
  render(createElement(SessionTreeDialog, { open: true, prompts: shuffled, onSelect: () => {}, onClose: () => {} }));
  assert.deepEqual(screen.getAllByRole('option').map(option => option.firstElementChild?.textContent), ['1', '2', '3']);
});

test('an existing transcript can branch from a persisted prompt without jumping or sending', () => {
  const indexed = sessionTreePrompts([
    { id: 'saved-entry:0:text', type: 'user', content: 'original prompt', timestamp: 0 },
    { id: 'optimistic', type: 'user', content: 'pending', timestamp: 0 },
  ] as never[], message => String(message.id));
  const chosen: string[] = [];
  render(createElement(SessionTreeDialog, {
    open: true, prompts: indexed, onClose: () => chosen.push('close'),
    onSelect: () => chosen.push('jump'), onBranch: prompt => chosen.push(String(prompt.entryId)),
  }));
  fireEvent.click(screen.getByRole('button', { name: /Branch from here|branchMessage.branch/iu }));
  assert.deepEqual(chosen, ['saved-entry', 'close']);
});
