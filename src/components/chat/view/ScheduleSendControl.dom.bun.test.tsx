import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ScheduleSendControl from './ScheduleSendControl';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

function mount(onScheduled?: (prompt: string) => void) {
  return render(<form data-testid="clipped-composer" style={{ overflow: 'hidden', maxHeight: 100 }}>
    <ScheduleSendControl sessionId="qa" model="google-antigravity/gemini-3-flash" effort="default" prompt="unsent QA" onScheduled={onScheduled} />
  </form>);
}

test('schedule menu is compact, escapes the clipped composer and closes on Escape', () => {
  let requests = 0;
  globalThis.fetch = (async () => { requests++; throw new Error('No request expected'); }) as typeof fetch;
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Schedule send' }));
  const popup = screen.getByRole('dialog', { name: 'Schedule send' });
  assert.equal(screen.getByTestId('clipped-composer').contains(popup), false);
  assert.equal(popup.classList.contains('fixed'), true);
  assert.equal(popup.classList.contains('w-75'), true);
  assert.equal(screen.queryByRole('button', { name: 'When session is idle' }), null);
  assert.equal((screen.getByRole('button', { name: 'Queue message' }) as HTMLButtonElement).disabled, true);
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(requests, 0);
  assert.equal(document.activeElement, screen.getByRole('button', { name: 'Schedule send' }));
});

test('quota reset scheduling confirms an exact-model server task and retires the popup', async () => {
  const requests: Record<string, unknown>[] = [];
  const scheduled: string[] = [];
  globalThis.fetch = (async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: 'persisted-task' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  mount(prompt => scheduled.push(prompt));
  fireEvent.click(screen.getByRole('button', { name: 'Schedule send' }));
  assert.equal(screen.getByRole('button', { name: 'When model quota resets' }).getAttribute('aria-pressed'), 'true');
  assert.equal(screen.queryByLabelText('Send date and time'), null);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Authorize unattended send' }));
  fireEvent.click(screen.getByRole('button', { name: 'Queue message' }));
  await waitFor(() => assert.deepEqual(scheduled, ['unsent QA']));
  assert.equal(screen.queryByRole('dialog'), null);
  assert.deepEqual(requests, [{
    sessionId: 'qa', model: 'google-antigravity/gemini-3-flash',
    effort: 'default', prompt: 'unsent QA', mode: 'quota', authorized: true,
  }]);
});

test('a chat with no history starts a session and schedules its first message into it', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const scheduled: string[] = [];
  globalThis.fetch = (async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ id: 'task-new' }), { status: 201 });
  }) as typeof fetch;
  render(<ScheduleSendControl
    model="google-antigravity/gemini-3-flash"
    effort="default"
    prompt="first message in a new chat"
    resolveSessionId={async () => 'new-session'}
    onScheduled={(prompt) => scheduled.push(prompt)}
  />);
  fireEvent.click(screen.getByRole('button', { name: 'Schedule send' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Authorize unattended send' }));
  fireEvent.click(screen.getByRole('button', { name: 'Queue message' }));
  await waitFor(() => assert.deepEqual(scheduled, ['first message in a new chat']));
  assert.equal(bodies[0]?.sessionId, 'new-session');
  assert.equal(bodies[0]?.prompt, 'first message in a new chat');
});

test('time scheduling offers a compact recurrence picker, not a native select', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Schedule send' }));
  fireEvent.click(screen.getByRole('button', { name: 'At a specific time' }));
  assert.ok(screen.getByLabelText('Send date and time'));
  fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
  assert.equal(screen.queryByRole('combobox'), null);
  fireEvent.click(screen.getByRole('option', { name: 'Every day' }));
  assert.ok(screen.getByRole('button', { name: 'Repeat' }).textContent?.includes('Every day'));
  assert.equal(screen.queryByRole('listbox'), null);
});

test('a scheduling failure leaves the draft and menu intact and shows the server reason', async () => {
  const scheduled: string[] = [];
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'No fresh quota reset time is available.' }), {
    status: 400, headers: { 'Content-Type': 'application/json' },
  })) as typeof fetch;
  mount(prompt => scheduled.push(prompt));
  fireEvent.click(screen.getByRole('button', { name: 'Schedule send' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Authorize unattended send' }));
  fireEvent.click(screen.getByRole('button', { name: 'Queue message' }));
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /No fresh quota reset time/u));
  assert.ok(screen.getByRole('dialog', { name: 'Schedule send' }));
  assert.deepEqual(scheduled, []);
});
