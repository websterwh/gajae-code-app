import type { Writable } from 'node:stream';

export type Child = {
  pid?: number;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
  stdin: Writable;
  stdout: NodeJS.ReadableStream;
  stdio?: Array<NodeJS.ReadableStream | NodeJS.WritableStream | null | undefined>;
  stderr?: NodeJS.ReadableStream;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
};

// A failed group verification can be retried after ChildProcess already emitted
// close. Retain that proof across attempts; Node never replays the close event.
const closedWorkers = new WeakSet<Child>();

export function killWorkerTree(
  child: Child,
  platform: NodeJS.Platform = process.platform,
  kill: (pid: number, signal: NodeJS.Signals | 0) => void = process.kill,
): Promise<void> {
  if (platform === 'win32') {
    // Windows runtime is frozen in v2; no verified tree-reap implementation exists.
    return Promise.reject(new Error('GJC worker tree reaping is unconfirmed on Windows.'));
  }
  return new Promise((resolve, reject) => {
    let closed = closedWorkers.has(child);
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const reapProcessGroup = (): void => {
      try {
        kill(-child.pid!, 'SIGKILL');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH' && code !== 'EPERM') throw error;
      }
      try {
        child.kill('SIGKILL');
      } catch {
        // A concurrently exited child cannot prevent process-group verification.
      }
    };
    const verifyProcessGroup = (): void => {
      if (settled) return;
      if (!child.pid) {
        if (closed) finish();
        return;
      }
      try {
        reapProcessGroup();
        kill(-child.pid, 0);
        setTimeout(verifyProcessGroup, 25);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ESRCH') {
          if (closed) finish();
          else setTimeout(verifyProcessGroup, 25);
        } else if (code === 'EPERM') {
          setTimeout(verifyProcessGroup, 25);
        } else {
          finish(new Error('GJC worker process group termination could not be verified.', { cause: error }));
        }
      }
    };
    child.on('close', () => {
      closedWorkers.add(child);
      closed = true;
      verifyProcessGroup();
    });
    const timer = setTimeout(() => finish(new Error('GJC worker tree termination timed out.')), 5_000);
    timer.unref?.();
    try {
      if (child.pid) {
        try {
          kill(-child.pid, 'SIGKILL');
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'ESRCH' && code !== 'EPERM') throw error;
          try {
            child.kill('SIGKILL');
          } catch {
            // A concurrently exited child cannot prevent process-group verification.
          }
        }
      } else if (!child.kill('SIGKILL')) {
        throw new Error('GJC worker process could not be terminated.');
      }
      verifyProcessGroup();
    } catch (error) {
      finish(error instanceof Error ? error : new Error('GJC worker tree termination failed.'));
    }
  });
}
