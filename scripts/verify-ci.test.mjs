import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { verificationPlan } from './verify-ci.mjs';

test('CI retains every canonical verification gate and both isolated test groups', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const plan = verificationPlan(scripts.verify);
  const commands = [...plan.checks, ...plan.server, ...plan.client];
  assert.deepEqual(plan.server, ['npm test -- --group=server', 'npm run test:e2e:gjc']);
  assert.deepEqual(plan.client, ['npm test -- --group=client']);
  assert.deepEqual([...new Set(commands.map(command => command.startsWith('npm test -- ') ? 'npm test' : command))].sort(), scripts.verify.split(' && ').sort());
  assert.throws(() => verificationPlan(scripts.verify + ' && npm run new-security-check'), /Canonical verify command changed/);
  assert.throws(() => verificationPlan(scripts.verify.replace('npm run audit && ', '')), /Canonical verify command changed/);
});
