import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import { GJC_WORKER_PROTOCOL_VERSION, parseGjcWorkerFrame } from './gjc-worker-protocol.js';

test('Bun console diagnostics cannot contaminate the worker protocol stream', () => {
  const workerUrl = new URL('./gjc-worker.ts', import.meta.url).href;
  const frame = { protocolVersion: GJC_WORKER_PROTOCOL_VERSION, kind: 'event', id: 'console-test', method: 'worker.status', payload: { runId: 'console-test' } };
  const child = spawnSync(process.execPath, ['-e', `
    import { claimProtocolStdout } from ${JSON.stringify(workerUrl)};
    const emit = claimProtocolStdout(process.stdout, process.stderr);
    console.log('sdk-log');
    console.info('sdk-info');
    console.debug('sdk-debug');
    console.warn('sdk-warn');
    console.error('sdk-error');
    console.table([{ diagnostic: 'sdk-table' }]);
    process.stdout.write('sdk-stream\\n');
    emit(${JSON.stringify(JSON.stringify(frame) + '\n')});
  `], { encoding: 'utf8', timeout: 15_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const lines = child.stdout.trim().split('\n');
  assert.equal(lines.length, 1, child.stdout);
  assert.deepEqual(parseGjcWorkerFrame(lines[0]), frame);
  for (const diagnostic of ['log', 'info', 'debug', 'warn', 'error', 'table', 'stream']) {
    assert.ok(child.stderr.includes(`sdk-${diagnostic}`), child.stderr);
  }
});
