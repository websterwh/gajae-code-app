import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { verificationPlan } from './verify-ci.mjs';

test('CI retains every canonical verification gate and all isolated Node/Bun test groups', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const plan = verificationPlan(scripts.verify);
  const commands = Object.values(plan).flat();
  assert.deepEqual(plan.build, ['npm run check:core', 'npm run build']);
  assert.deepEqual(plan['server-node'], ['npm test -- --group=server-node', 'npm run test:e2e:gjc']);
  assert.deepEqual(plan['server-bun-1'], ['npm test -- --group=server-bun-1']);
  assert.deepEqual(plan['server-bun-2'], ['npm test -- --group=server-bun-2']);
  assert.deepEqual(plan['client-node'], ['npm test -- --group=client-node']);
  assert.deepEqual(plan['client-bun-1'], ['npm test -- --group=client-bun-1']);
  assert.deepEqual(plan['client-bun-2'], ['npm test -- --group=client-bun-2']);
  assert.deepEqual([...new Set(commands.map(command => command.startsWith('npm test -- ') ? 'npm test' : command))].sort(), scripts.verify.split(' && ').sort());
  assert.throws(() => verificationPlan(scripts.verify + ' && npm run new-security-check'), /Canonical verify command changed/);
  assert.throws(() => verificationPlan(scripts.verify.replace('npm run audit && ', '')), /Canonical verify command changed/);
});
