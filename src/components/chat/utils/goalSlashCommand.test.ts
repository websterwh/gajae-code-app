import assert from 'node:assert/strict';
import test from 'node:test';

import { parseGoalSlashArgs } from './goalSlashCommand';

test('bare /goal opens its UI and show/status/get only display the current goal', () => {
  assert.deepEqual(parseGoalSlashArgs(''), { kind: 'open' });
  assert.deepEqual(parseGoalSlashArgs(' set '), { kind: 'open' });
  for (const input of ['show', 'STATUS', 'get']) assert.deepEqual(parseGoalSlashArgs(input), { kind: 'show' });
});

test('goal objectives preserve user text, including multi-line text and CLI set form', () => {
  assert.deepEqual(parseGoalSlashArgs('Implement tests and run CI'), { kind: 'create', objective: 'Implement tests and run CI' });
  assert.deepEqual(parseGoalSlashArgs('set Implement tests\nCheck CI'), { kind: 'create', objective: 'Implement tests\nCheck CI' });
  assert.deepEqual(parseGoalSlashArgs('CREATE Fix auth'), { kind: 'create', objective: 'Fix auth' });
});

test('goal lifecycle commands map to native operations; unknown words remain objectives', () => {
  for (const operation of ['pause', 'resume', 'drop', 'complete'] as const) {
    assert.deepEqual(parseGoalSlashArgs(operation), { kind: 'control', operation });
  }
  assert.deepEqual(parseGoalSlashArgs('ship a feature'), { kind: 'create', objective: 'ship a feature' });
});
