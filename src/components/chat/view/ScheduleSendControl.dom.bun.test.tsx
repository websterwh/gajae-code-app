import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import ScheduleSendControl from './ScheduleSendControl';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });
function mount() {
  return render(<form data-testid="clipped-composer" style={{ overflow: 'hidden', maxHeight: 100 }}>
    <ScheduleSendControl sessionId="qa" model="google-antigravity/gemini-3-flash" effort="default" prompt="unsent QA" />
  </form>);
}

test('schedule controls escape the clipping composer and close without sending', () => {
  let requests = 0;
  globalThis.fetch = (async () => { requests++; throw new Error('No request expected'); }) as typeof fetch;
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Schedule send' }));
  const dialog = screen.getByRole('dialog', { name: 'Schedule send' });
  assert.equal(screen.getByTestId('clipped-composer').contains(dialog), false);
  assert.equal(dialog.classList.contains('fixed'), true);
  assert.equal((screen.getByRole('button', { name: 'Schedule' }) as HTMLButtonElement).disabled, true);
  fireEvent.click(screen.getByRole('button', { name: 'Close schedule' }));
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(requests, 0);
  assert.equal(document.activeElement, screen.getByRole('button', { name: 'Schedule send' }));
});

test('Escape dismisses the schedule dialog and quota mode retains its explicit model', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Schedule send' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'When' }), { target: { value: 'quota' } });
  assert.ok(screen.getByText('google-antigravity/gemini-3-flash · default'));
  assert.equal(screen.queryByRole('combobox', { name: 'Repeat' }), null);
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog'), null);
});
