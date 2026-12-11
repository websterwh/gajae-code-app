import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { GJC_GOAL_MAX_OBJECTIVE, type GjcGoalSnapshot } from '../../../../shared/gjc-goal';
import '../../../i18n/config';

import GoalSlashDialog, { type GoalSlashDialogProps } from './GoalSlashDialog';

afterEach(cleanup);

const empty: GjcGoalSnapshot = { supported: true, canControl: true, goal: null, runId: null, resumeRequired: false };
const active: GjcGoalSnapshot = { ...empty, runId: 'run-1', goal: { id: 'goal-1', objective: 'Finish the integration', status: 'active', tokensUsed: 1200, timeUsedSeconds: 2, createdAt: 1, updatedAt: 2 } };
const base: GoalSlashDialogProps = { open: true, sessionAvailable: true, snapshot: empty, pending: false, connected: true, control: async () => {}, refresh: () => {}, onClose: () => {} };

test('goal editor prefills the objective, validates length and submits once while pending', async () => {
  const calls: Parameters<GoalSlashDialogProps['control']>[0][] = [];
  let finish!: () => void;
  let closed = 0;
  const result = new Promise<void>(resolve => { finish = resolve; });
  render(<GoalSlashDialog {...base} initialObjective="  Fix the tests  " control={async input => { calls.push(input); await result; }} onClose={() => { closed++; }} />);
  assert.ok(screen.getByRole('dialog', { name: 'Goal' }));
  const editor = screen.getByRole('textbox', { name: 'Goal objective' }) as HTMLTextAreaElement;
  const start = screen.getByRole('button', { name: 'Start goal' }) as HTMLButtonElement;
  assert.equal(editor.value, '  Fix the tests  ');
  assert.equal(editor.maxLength, GJC_GOAL_MAX_OBJECTIVE);
  fireEvent.change(editor, { target: { value: '   ' } });
  assert.equal(start.disabled, true);
  fireEvent.change(editor, { target: { value: 'a'.repeat(GJC_GOAL_MAX_OBJECTIVE + 1) } });
  assert.equal(start.disabled, true);
  fireEvent.change(editor, { target: { value: '  Fix the tests  ' } });
  fireEvent.submit(editor.closest('form')!);
  fireEvent.submit(editor.closest('form')!);
  assert.deepEqual(calls, [{ operation: 'create', objective: 'Fix the tests' }]);
  assert.equal(start.disabled, true);
  assert.equal(closed, 0);
  await act(async () => { finish(); });
  await waitFor(() => assert.equal(closed, 1));
});

test('active and paused goals show the objective and the correct controls, without replacing it', async () => {
  for (const [snapshot, action, operation] of [
    [active, 'Pause', 'pause'],
    [{ ...active, goal: { ...active.goal!, status: 'paused' as const } }, 'Resume', 'resume'],
    [active, 'Mark complete', 'complete'],
  ] as const) {
    const calls: unknown[] = [];
    render(<GoalSlashDialog {...base} snapshot={snapshot} initialObjective="Replace this" control={async input => { calls.push(input); }} />);
    assert.ok(screen.getByText('Finish the integration'));
    assert.equal(screen.queryByRole('textbox', { name: 'Goal objective' }), null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: action })); });
    assert.deepEqual(calls, [{ operation }]);
    cleanup();
  }
});

test('drop always requires explicit confirmation, including when opened by /goal drop', async () => {
  for (const confirmDrop of [false, true]) {
    const calls: unknown[] = [];
    render(<GoalSlashDialog {...base} snapshot={active} confirmDrop={confirmDrop} control={async input => { calls.push(input); }} />);
    if (!confirmDrop) fireEvent.click(screen.getByRole('button', { name: 'Cancel goal' }));
    assert.ok(screen.getByText('Cancel this goal?'));
    assert.deepEqual(calls, []);
    fireEvent.click(screen.getByRole('button', { name: 'Keep goal' }));
    assert.deepEqual(calls, []);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel goal' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' })); });
    assert.deepEqual(calls, [{ operation: 'drop' }]);
    cleanup();
  }
});

test('creation requires an available session, a connected owner and an authoritative snapshot', () => {
  for (const props of [
    { sessionAvailable: false },
    { snapshot: undefined, pending: true },
    { connected: false },
    { snapshot: { ...empty, canControl: false } },
    { snapshot: { ...empty, supported: false } },
  ]) {
    let calls = 0;
    render(<GoalSlashDialog {...base} {...props} initialObjective="Valid objective" control={async () => { calls++; }} />);
    const start = screen.queryByRole('button', { name: 'Start goal' }) as HTMLButtonElement | null;
    assert.ok(!start || start.disabled);
    if (start) fireEvent.click(start);
    assert.equal(calls, 0);
    if (props.sessionAvailable === false) assert.ok(screen.getByText('Open an existing code session to control goals.'));
    cleanup();
  }
});

test('failed goal mutation keeps the objective and exposes a refresh action', async () => {
  let closed = 0;
  let refreshed = 0;
  render(<GoalSlashDialog {...base} initialObjective="Preserve the objective" control={async () => { throw new Error('The active run changed.'); }} refresh={() => { refreshed++; }} onClose={() => { closed++; }} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start goal' })); });
  assert.match(screen.getByRole('alert').textContent ?? '', /The active run changed/);
  assert.equal((screen.getByRole('textbox', { name: 'Goal objective' }) as HTMLTextAreaElement).value, 'Preserve the objective');
  assert.equal(closed, 0);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh goal' }));
  assert.equal(refreshed, 1);
  assert.equal(screen.queryByRole('alert'), null);
});
