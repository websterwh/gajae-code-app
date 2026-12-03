import { mkdtempSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { splitBunTests } from './bun-test-shards.mjs';

// Permission assertions in the build and release tests spell out 0644/0755
// modes, and their fixtures create files with those modes. A restrictive umask
// from the host shell (this app's container runs with 077 so every file it
// writes stays owner-only) would silently strip that bit before the code under
// test ever sees it, so the suite runs with the conventional mode instead.
process.umask(0o022);

const args = process.argv.slice(2);
const group = args.length === 0 ? 'all' : args[0]?.split('=')[1];
if (args.length > 1 || (args.length === 1 && !args[0].startsWith('--group=')) || !['all', 'server', 'client', 'server-node', 'server-bun', 'client-node', 'client-bun', 'server-bun-1', 'server-bun-2', 'client-bun-1', 'client-bun-2'].includes(group)) {
  throw new Error('Usage: node scripts/run-tests.mjs [--group=server|client|server-node|server-bun|client-node|client-bun|server-bun-1|server-bun-2|client-bun-1|client-bun-2]');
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
  env.GIT_CONFIG_GLOBAL = process.env.GIT_CONFIG_GLOBAL ?? path.join(os.homedir(), '.gitconfig');
  env.HOME = home;
  for (const name of ['GJC_CODING_AGENT_DIR', 'PI_CODING_AGENT_DIR', 'GJC_CONFIG_DIR', 'PI_CONFIG_DIR', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME']) {
    delete env[name];
  }
  return { env, dispose: () => rmSync(home, { recursive: true, force: true }) };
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
    const isolated = isolatedTestEnvironment();
    const result = spawnSync(bun.path, ['test', file], {
      cwd: process.cwd(),
      env: isolated.env,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    isolated.dispose();
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

const [serverTestsAll, clientTests, scriptTests, deployTests] = await Promise.all([
  collectTests('server'),
  collectTests('src'),
  // Build and release tooling: plain Node, no tsconfig. This is where the
  // distribution-exclusion stubs are checked before any payload is built.
  collectTests('scripts'),
  // Host-side tooling that runs on the Docker host, outside the app bundle.
  collectTests('deploy'),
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
