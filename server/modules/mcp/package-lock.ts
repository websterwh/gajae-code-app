import { spawn } from 'node:child_process';

export class PackageLockBusyError extends Error {
  constructor() {
    super('Package provisioning is still running; try again when it finishes.');
    this.name = 'PackageLockBusyError';
  }
}

/**
 * The Docker entrypoint exports an internal lock path before it launches
 * either the boot provisioner or the app. flock is released by the kernel on
 * process exit, including a crash; never delete the lock file itself.
 * Outside that image there is no separate boot process to coordinate with.
 */
export async function withPackageLock<T>(task: () => Promise<T>, waitSeconds = 1800): Promise<T> {
  const file = process.env.GJC_PACKAGE_LOCK_FILE;
  if (!file) return task();
  const child = spawn('flock', ['-x', '-w', String(waitSeconds), file, 'sh', '-c', 'printf "locked\\n"; cat >/dev/null'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => resolve());
    child.once('error', () => resolve());
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve());
      child.once('error', reject);
      child.once('close', () => reject(new PackageLockBusyError()));
    });
    return await task();
  } finally {
    child.stdin.end();
    await closed;
  }
}
