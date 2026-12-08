import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const WORKER_LOG_MAX_BYTES = 4 * 1024 * 1024;
const workerLogPath = join(homedir(), '.gajae-app', 'logs', 'gjc-worker.log');

/**
 * Persists worker diagnostics (stderr and swallowed run failures) to disk.
 * Protocol responses stay sanitized, so this file is the only place an operator
 * can see why a run reported the generic "GJC worker failed." message.
 */
function appendWorkerDiagnostic(message: string): void {
  const text = message.endsWith('\n') ? message : `${message}\n`;
  try {
    mkdirSync(dirname(workerLogPath), { recursive: true });
    if ((statSync(workerLogPath, { throwIfNoEntry: false })?.size ?? 0) > WORKER_LOG_MAX_BYTES) {
      writeFileSync(workerLogPath, '');
    }
    appendFileSync(workerLogPath, `${new Date().toISOString()} ${text}`);
  } catch {
    // Diagnostics are best-effort and must never affect worker lifecycle handling.
  }
}

const INITIALIZATION_DIAGNOSTIC = /^GJC worker initialization failed/u;
/** A worker that dies (or crashes) is an app-level event too: the sanitized run
 * message is all the chat shows, so the reason must reach the server output. */
const FATAL_WORKER_DIAGNOSTIC = /^GJC worker (?:exited|uncaught exception|unhandled rejection|protocol rejected|request rejected|protocol failure)/u;

/**
 * Worker stderr is file-only (it is noisy: terminal bells, SDK chatter), but a
 * worker that never initialized is an app-level event operators must be able
 * to see in the server output, not just in the log file.
 */
export function reportWorkerDiagnostic(message: string): void {
  appendWorkerDiagnostic(message);
  for (const line of message.split('\n')) {
    if (INITIALIZATION_DIAGNOSTIC.test(line) || FATAL_WORKER_DIAGNOSTIC.test(line)
      || /^GJC (?:worker startup:|worker tree termination failed\.|run tree termination failed\.|provider quota probe failed:)/u.test(line)) {
      console.error(`[GJC] ${line.trimEnd()}`);
    }
  }
}
