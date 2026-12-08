import { createWriteStream } from 'node:fs';

import { verifyRuntimeManifest } from './gjc-runtime-manifest.js';
import { runGjcWorkerEntrypoint, type GjcWorkerRuntime } from './gjc-worker.js';

async function loadBunSdkRuntime(): Promise<GjcWorkerRuntime> {
  console.warn('GJC worker startup: verifying runtime manifest');
  const sdkPatch = await verifyRuntimeManifest();
  console.warn('GJC worker startup: importing SDK adapter');
  const { createGjcBunSdkAdapter } = await import('./gjc-bun-sdk-adapter.js');
  console.warn('GJC worker startup: SDK adapter imported');
  return createGjcBunSdkAdapter(undefined, sdkPatch);
}

// Native SDK output may write fd1 directly. POSIX production launches give
// protocol frames a dedicated pipe; stdout/stderr stay diagnostic channels.
const protocolFd = process.env.GJC_WORKER_PROTOCOL_FD;
if (protocolFd !== undefined && protocolFd !== '3') throw new Error('Invalid worker protocol output channel.');
const output = protocolFd === '3' ? createWriteStream('', { fd: 3, autoClose: false }) : process.stdout;
runGjcWorkerEntrypoint(process.stdin, output, process.stderr, { runtime: loadBunSdkRuntime });
