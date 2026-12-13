import type { Writable } from 'node:stream';
import { spawnSync } from 'node:child_process';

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

/** Keep standalone workers in the Rust-supervised local runtime process group. */
export function shouldDetachGjcWorker(platform: NodeJS.Platform, desktopMode: boolean): boolean {
  return platform !== 'win32' && !desktopMode;
}

// A failed group verification can be retried after ChildProcess already emitted
// close. Retain that proof across attempts; Node never replays the close event.
const closedWorkers = new WeakSet<Child>();

export function killWorkerTree(
  child: Child,
  platform: NodeJS.Platform = process.platform,
  kill: (pid: number, signal: NodeJS.Signals | 0) => void = process.kill,
  detached = true,
): Promise<void> {
  if (platform === 'win32') {
    // Every Windows worker is launched by createWindowsJobLaunch. Its guard
    // owns a KILL_ON_JOB_CLOSE Job Object containing the worker and all of its
    // descendants. Terminating the guard closes that handle and reaps the
    // entire tree without relying on taskkill's best-effort process snapshot.
    return new Promise((resolve, reject) => {
      const root = child.pid;
      if (!root) {
        reject(new Error('Windows GJC worker guard has no verifiable process ID.'));
        return;
      }
      let closed = closedWorkers.has(child) || child.exitCode != null || child.signalCode != null;
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const verify = (): void => {
        if (settled) return;
        if (!closed) {
          setTimeout(verify, 25).unref?.();
          return;
        }
        try {
          kill(root, 0);
          setTimeout(verify, 25).unref?.();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') finish();
          else if ((error as NodeJS.ErrnoException).code === 'EPERM') setTimeout(verify, 25).unref?.();
          else finish(new Error('Windows GJC worker guard termination could not be verified.', { cause: error }));
        }
      };
      const timer = setTimeout(() => finish(new Error('Windows GJC worker job-object termination timed out.')), 5_000);
      timer.unref?.();
      child.on('close', () => {
        closedWorkers.add(child);
        closed = true;
        verify();
      });
      try {
        if (!closed && !child.kill('SIGKILL')) {
          throw new Error('Windows GJC worker guard could not be terminated.');
        }
        verify();
      } catch (error) {
        finish(error instanceof Error ? error : new Error('Windows GJC worker job-object termination failed.'));
      }
    });
  }
  if (!detached) {
    // A standalone desktop runtime deliberately keeps workers in the local
    // server's private process group so the Rust supervisor can reap every
    // descendant after an unexpected Node exit. For an individual worker
    // abort, snapshot and terminate only that worker's descendants; never
    // signal the shared process group (which also contains the local server).
    return new Promise((resolve, reject) => {
      const root = child.pid;
      if (!root) return child.kill('SIGKILL') ? resolve() : reject(new Error('GJC worker could not be terminated.'));
      const snapshot = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' });
      if (snapshot.error || snapshot.status !== 0) {
        reject(new Error('Could not inspect attached GJC worker descendants.', { cause: snapshot.error }));
        return;
      }
      const children = new Map<number, number[]>();
      for (const line of snapshot.stdout.split(/\r?\n/)) {
        const [pidText, parentText] = line.trim().split(/\s+/);
        const pid = Number(pidText);
        const parent = Number(parentText);
        if (!Number.isInteger(pid) || !Number.isInteger(parent)) continue;
        const siblings = children.get(parent) ?? [];
        siblings.push(pid);
        children.set(parent, siblings);
      }
      const descendants: number[] = [];
      const visit = (parent: number): void => {
        for (const pid of children.get(parent) ?? []) {
          visit(pid);
          descendants.push(pid);
        }
      };
      visit(root);
      for (const pid of descendants) {
        try { kill(pid, 'SIGKILL'); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            reject(new Error(`Could not terminate GJC worker descendant ${pid}.`, { cause: error }));
            return;
          }
        }
      }
      try { child.kill('SIGKILL'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
          reject(new Error('Could not terminate the attached GJC worker.', { cause: error }));
          return;
        }
      }
      let closed = closedWorkers.has(child) || child.exitCode != null || child.signalCode != null;
      const timer = setTimeout(() => finish(new Error('Attached GJC worker tree termination timed out.')), 5_000);
      const finish = (error?: Error): void => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      child.on('close', () => { closed = true; });
      const verify = (): void => {
        if (!closed) {
          setTimeout(verify, 25).unref?.();
          return;
        }
        for (const pid of [root, ...descendants]) {
          try {
            kill(pid, 0);
            setTimeout(verify, 25).unref?.();
            return;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
              setTimeout(verify, 25).unref?.();
              return;
            }
          }
        }
        finish();
      };
      verify();
    });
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
