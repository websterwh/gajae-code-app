import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { splitBunTestCases, splitBunTests } from './bun-test-shards.mjs';

// Permission assertions in the build and release tests spell out 0644/0755
// modes, and their fixtures create files with those modes. A restrictive umask
// from the host shell (this app's container runs with 077 so every file it
// writes stays owner-only) would silently strip that bit before the code under
// test ever sees it, so the suite runs with the conventional mode instead.
process.umask(0o022);

const args = process.argv.slice(2);
const group = args.length === 0 ? 'all' : args[0]?.split('=')[1];
if (args.length > 1 || (args.length === 1 && !args[0].startsWith('--group=')) || !['all', 'server', 'client', 'server-node', 'server-bun', 'client-node', 'client-bun', 'server-bun-1', 'server-bun-2', 'client-bun-1', 'client-bun-2', 'desktop-ui'].includes(group)) {
  throw new Error('Usage: node scripts/run-tests.mjs [--group=server|client|server-node|server-bun|client-node|client-bun|server-bun-1|server-bun-2|client-bun-1|client-bun-2|desktop-ui]');
}

// Only server suites execute the native jobs authority. Client lanes keep their
// SDK/layout preflight without compiling an unused Rust executable.
if (group === 'all' || group === 'server' || group.startsWith('server-')) {
  const build = spawnSync(process.execPath, ['scripts/build-rust-core.mjs'], { stdio: 'inherit' });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:js|mjs|ts|tsx)$/;
// `.tsx` too: component tests that need a DOM run on Bun as well, under
// `*.dom.bun.test.tsx`.
const BUN_TEST_FILE_PATTERN = /\.bun\.(?:test|spec)\.tsx?$/;
// scripts/release contains source tests for the shipped packages. Only skip
// generated/dependency trees; top-level release artifacts are never test roots.
const SKIPPED_DIRECTORIES = new Set(['dist', 'dist-server', 'node_modules']);

const [nodeMajor, nodeMinor, nodePatch] = process.versions.node.split('.').map(Number);
const meetsMinimumNodeVersion =
  (nodeMajor === 22 && (nodeMinor > 22 || (nodeMinor === 22 && nodePatch >= 2))) ||
  (nodeMajor === 24 && (nodeMinor > 15 || (nodeMinor === 15 && nodePatch >= 0)));

if (!meetsMinimumNodeVersion) {
  console.error(
    `[test] Node 22.22.2+ (22.x) or 24.15.0+ (24.x) is required; current runtime is Node ${process.versions.node}.`,
  );
  process.exit(1);
}

async function collectTests(root) {
  const files = [];

  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(entryPath);
      } else if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
        files.push(entryPath);
      }
    }
  }

  await visit(root);
  return files.sort();
}

function runTests(label, files, { tsconfig, timeout } = {}) {
  if (files.length === 0) {
    throw new Error(`[test] ${label}: no test files were discovered.`);
  }

  console.log(`\n[test] ${label}: ${files.length} files`);
  // Node applies this to each isolated test file, including a file that has
  // passed its assertions but retains a timer or child process. A timeout is
  // reported as a failing file, not silently force-exited as a success.
  const timeoutArgs = timeout ? [`--test-timeout=${timeout}`] : [];
  const args = tsconfig
    ? ['--import', 'tsx', '--test', ...timeoutArgs, ...files]
    : ['--test', ...timeoutArgs, ...files];
  const result = spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    env: tsconfig ? { ...process.env, TSX_TSCONFIG_PATH: tsconfig } : process.env,
    stdio: 'inherit',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const REQUIRED_BUN_VERSION = '1.4.0';
// The 5-second Bun default is too tight for real SDK/MCP fixtures on slower
// hosted runners (notably Intel macOS). Keep per-test isolation/concurrency,
// but give those fixtures the same headroom as the Node server lane.
const BUN_TEST_TIMEOUT_MS = 20_000;

function resolveBunExecutable() {
  const bundled = path.join(process.cwd(), 'dist-native', process.platform === 'win32' ? 'bun.exe' : 'bun');
  const candidates = [bundled, 'bun'];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (!probe.error && probe.status === 0) return { path: candidate, version: probe.stdout.trim() };
  }
  return null;
}

function isolatedTestEnvironment() {
  const env = { ...process.env };
  // Test-created SDK sessions must not inherit the operator terminal identity.
  // Otherwise SessionManager publishes a temporary transcript as the active
  // tmux pane breadcrumb (for example terminal-sessions/tmux-%0).
  for (const name of ['TMUX', 'TMUX_PANE', 'KITTY_WINDOW_ID', 'TERM_SESSION_ID', 'WT_SESSION']) {
    delete env[name];
  }
  // The SDK writes its log, crash journal and handled-error records under
  // `~/.gjc`. Test sessions that fail on purpose would otherwise land in the
  // operator's real crash journal and daily log as if the app had crashed,
  // which is the evidence #158/#162 are judged on. A throwaway home keeps
  // them out; git keeps the operator's global config so commit fixtures work.
  const home = mkdtempSync(path.join(os.tmpdir(), 'gjc-test-home-'));
  const temp = path.join(home, 'tmp');
  mkdirSync(temp, { recursive: true });
  env.GIT_CONFIG_GLOBAL = process.env.GIT_CONFIG_GLOBAL ?? path.join(os.homedir(), '.gitconfig');
  env.HOME = home;
  env.TMPDIR = temp;
  env.TMP = temp;
  env.TEMP = temp;
  for (const name of ['GJC_CODING_AGENT_DIR', 'PI_CODING_AGENT_DIR', 'GJC_CONFIG_DIR', 'PI_CONFIG_DIR', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME']) {
    delete env[name];
  }
  return { env, home, dispose: () => rmSync(home, { recursive: true, force: true }) };
}

function isolatedProcessIds(home) {
  if (process.platform === 'win32') {
    const escaped = home.replace(/'/gu, "''");
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${escaped}') } | ForEach-Object { $_.ProcessId }`,
    ], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    if (result.error || result.status !== 0) {
      throw new Error(`Could not inspect isolated test processes: ${result.stderr || result.error || result.status}`);
    }
    return result.stdout.split(/\r?\n/u).map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  }

  const result = spawnSync('ps', ['-axo', 'pid=,stat=,command='], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error(`Could not inspect isolated test processes: ${result.stderr || result.error || result.status}`);
  }
  return result.stdout.split('\n').flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/u);
    // A zombie is already terminated and cannot be signalled or hold files
    // open; container init may not reap it before this short cleanup check.
    // Keep checking every live state so an actual leaked child still fails.
    if (!match || match[2].startsWith('Z') || !match[3].includes(home)) return [];
    const pid = Number(match[1]);
    return Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid ? [pid] : [];
  });
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    throw error;
  }
}

function cleanupIsolatedProcesses(home) {
  const pids = isolatedProcessIds(home);
  if (pids.length === 0) return;
  if (process.platform === 'win32') {
    for (const pid of pids) {
      const result = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      if (result.error) throw result.error;
    }
  } else {
    for (const pid of pids) {
      try { process.kill(pid, 'SIGTERM'); } catch (error) { if (error?.code !== 'ESRCH') throw error; }
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    for (const pid of pids) {
      if (!processIsAlive(pid)) continue;
      try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error?.code !== 'ESRCH') throw error; }
    }
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  const survivors = isolatedProcessIds(home);
  if (survivors.length) throw new Error(`Isolated Bun tests left owned processes running: ${survivors.join(', ')}`);
}

function runBunTests(label, files) {
  if (files.length === 0) return;
  const bun = resolveBunExecutable();
  if (!bun) {
    console.error(`[test] ${label}: Bun runtime is required (dist-native/bun or PATH); run scripts/fetch-bun.mjs.`);
    process.exit(1);
  }
  if (bun.version !== REQUIRED_BUN_VERSION) {
    console.error(`[test] ${label}: Bun ${REQUIRED_BUN_VERSION} is required; found ${bun.version || 'unknown'}.`);
    process.exit(1);
  }
  console.log(`\n[test] ${label}: ${files.length} files (bun ${bun.version})`);
  // Keep each contract file isolated so leaked globals, timers, or worker state
  // cannot make the aggregate Bun phase order-dependent.
  for (const file of files) {
    const contractPatterns = file.replaceAll('\\', '/').endsWith('server/gjc-sdk-contract.bun.test.ts')
      ? splitBunTestCases(readFileSync(file, 'utf8'))
      : [null];
    for (const pattern of contractPatterns) {
      const isolated = isolatedTestEnvironment();
      const bunPath = path.resolve(bun.path);
      // A Bun contract can spawn nested CLI workers with `bun`; make the exact
      // pinned executable discoverable to those children as well as this runner.
      const bunDirectory = path.dirname(bunPath);
      isolated.env.PATH = [bunDirectory, isolated.env.PATH].filter(Boolean).join(path.delimiter);
      // The SDK contract file owns temporary SQLite stores, session trees and
      // child processes. Bun's default 20-way test concurrency races those
      // fixtures and can exhaust the macOS per-process descriptor ceiling.
      // Its node:test compatibility layer also retains descriptors across a
      // long file, so execute bounded name shards in fresh processes.
      const useIsolatedClientCwd = label === 'client-bun';
      const cwd = useIsolatedClientCwd ? path.join(isolated.home, 'cwd') : process.cwd();
      if (useIsolatedClientCwd) mkdirSync(cwd, { recursive: true });
      // Bun recursively opens directory descriptors under its current working
      // directory during test discovery, even when an individual file is
      // explicitly named. This repository has over 29,000 directories and
      // approaches macOS kern.maxfilesperproc before some React tests finish
      // resolving their dependencies. Client Bun tests do not depend on cwd;
      // run them from the isolated home and explicitly load the repository's
      // DOM preload so the normal component-test environment is preserved.
      const bunArgs = useIsolatedClientCwd
        ? [`--preload=${path.resolve('scripts/bun-dom-preload.ts')}`, 'test', '--max-concurrency=1']
        : ['test', '--max-concurrency=1'];
      bunArgs.push(`--timeout=${BUN_TEST_TIMEOUT_MS}`);
      if (pattern) bunArgs.push(`--test-name-pattern=${pattern}`);
      bunArgs.push(path.resolve(file));
      const result = spawnSync(bunPath, bunArgs, {
        cwd,
        env: isolated.env,
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      try {
        cleanupIsolatedProcesses(isolated.home);
      } finally {
        isolated.dispose();
      }
      if (result.error) throw result.error;
      if (result.status !== 0) process.exit(result.status ?? 1);
    }
  }
}

const [serverTestsAll, clientTests, scriptTests, deployTests, desktopUiTests] = await Promise.all([
  collectTests('server'),
  collectTests('src'),
  // Build and release tooling: plain Node, no tsconfig. This is where the
  // distribution-exclusion stubs are checked before any payload is built.
  collectTests('scripts'),
  // Host-side tooling that runs on the Docker host, outside the app bundle.
  collectTests('deploy'),
  // Native Tauri settings webview: keep its enrollment/standalone gating under
  // the same Node test lane as the rest of the desktop distribution contracts.
  collectTests('desktop-rs/ui'),
]);
const serverBunTests = serverTestsAll.filter((file) => BUN_TEST_FILE_PATTERN.test(file));
const serverTests = serverTestsAll.filter((file) => !BUN_TEST_FILE_PATTERN.test(file));
const clientBunTests = clientTests.filter((file) => BUN_TEST_FILE_PATTERN.test(file));
const clientNodeTests = clientTests.filter((file) => !BUN_TEST_FILE_PATTERN.test(file));

if (['all', 'server', 'server-node'].includes(group)) {
  runTests('server', serverTests, { tsconfig: 'server/tsconfig.json', timeout: 120_000 });
}
if (['all', 'server', 'server-bun'].includes(group)) {
  runBunTests('server-bun', serverBunTests);
} else if (group.startsWith('server-bun-')) {
  runBunTests(group, splitBunTests(serverBunTests)[Number(group.at(-1)) - 1]);
}
if (['all', 'client', 'client-node'].includes(group)) {
  runTests('client', clientNodeTests, { tsconfig: 'tsconfig.json' });
}
if (['all', 'client', 'client-bun'].includes(group)) {
  runBunTests('client-bun', clientBunTests);
} else if (group.startsWith('client-bun-')) {
  runBunTests(group, splitBunTests(clientBunTests)[Number(group.at(-1)) - 1]);
}
if (['all', 'client', 'client-node'].includes(group)) {
  runTests('scripts', scriptTests);
  runTests('deploy', deployTests);
}
if (['all', 'desktop-ui'].includes(group)) {
  runTests('desktop-ui', desktopUiTests);
}
