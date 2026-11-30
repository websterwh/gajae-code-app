#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Derive the CI plan from the canonical local/SDK verification command. An
// added gate must be assigned explicitly; CI must never silently omit it.
const CHECKS = new Set([
  'npm run check:sdk-patch', 'npm run audit', 'npm run check:licenses',
  'npm run check:notices', 'npm run typecheck',
  'npm run lint', 'npm run check:identity',
]);

const BUILD = new Set(['npm run check:core', 'npm run build']);

export function verificationPlan(verify) {
  const commands = verify.split(' && ');
  const expected = new Set([...CHECKS, ...BUILD, 'npm test', 'npm run test:e2e:gjc']);
  if (commands.length !== expected.size || commands.some(command => !expected.delete(command)) || expected.size !== 0) {
    throw new Error('Canonical verify command changed: update the CI lane assignments.');
  }
  return {
    checks: commands.filter(command => CHECKS.has(command)),
    build: commands.filter(command => BUILD.has(command)),
    'server-node': ['npm test -- --group=server-node', 'npm run test:e2e:gjc'],
    'server-bun-1': ['npm test -- --group=server-bun-1'],
    'server-bun-2': ['npm test -- --group=server-bun-2'],
    'client-node': ['npm test -- --group=client-node'],
    'client-bun-1': ['npm test -- --group=client-bun-1'],
    'client-bun-2': ['npm test -- --group=client-bun-2'],
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const plan = verificationPlan(scripts.verify);
  const lane = process.argv[2];
  if (process.argv.length !== 3 || !Object.hasOwn(plan, lane)) throw new Error('Expected one of the verification lanes: ' + Object.keys(plan).join(', '));
  for (const command of plan[lane]) {
    const [, ...args] = command.split(' ');
    console.log('[verify-ci]', lane, command);
    const result = spawnSync('npm', args, { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
