import assert from 'node:assert/strict';
import { lstat, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  emptyLedger,
  ledgerFilePath,
  readLedger,
  recordFailure,
  recordInstalled,
  writeLedger,
} from './ledger.js';
import { normalizeCatalogEntry } from './catalog.js';
import {
  autoUpdatePackages,
  installCommand,
  provisionPackages,
  pruneDanglingLinks,
  serverPackages,
  uninstallCommand,
  uvToolVersion,
  verifyCommand,
  type CommandRunner,
} from './provision.js';
import { parsePackageSpec } from './pins.js';
import { shellInstallerSpec } from './shell-installer.js';
import { provisionStateIsLive } from './provision-state.js';

type Reply = { code: number; stdout?: string; stderr?: string };

function scripted(replies: Record<string, Reply>, calls: string[]): CommandRunner {
  return async (command, args) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    const reply = replies[line] ?? { code: 1, stderr: `unexpected command: ${line}` };
    return { code: reply.code, stdout: reply.stdout ?? '', stderr: reply.stderr ?? '' };
  };
}

test('an uninstall leaves no dangling PATH link behind', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gajae-shims-'));
  try {
    // What a removed aqua package left: a link whose binary is gone, ahead of
    // the working one in PATH, so `zoxide` reads "No such file or directory".
    const dead = join(dir, 'zoxide');
    await symlink(join(dir, 'gone-binary'), dead);
    const live = join(dir, 'kept');
    await writeFile(join(dir, 'real-binary'), '');
    await symlink(join(dir, 'real-binary'), live);

    assert.deepEqual(pruneDanglingLinks(['zoxide', 'kept'], dir), [dead]);
    await assert.rejects(lstat(dead));
    assert.ok(await lstat(live));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('every configured server with a package is installed, including one that runs a binary', () => {
  const catalog = [
    normalizeCatalogEntry({
      name: 'mempalace', transport: 'stdio', command: 'uvx', args: ['--from', 'mempalace', 'mempalace-mcp'],
    }, 'bundled')!,
  ];
  const packages = serverPackages({
    playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
    serena: { command: 'uvx', args: ['--from', 'git+https://github.com/oraios/serena', 'serena', 'start-mcp-server'], pin: '0.4.1' },
    mempalace: { command: '/root/.gjc/app/bin/mempalace-mcp' },
    canvas: { type: 'http', url: 'https://canvas.example/mcp' },
    off: { command: 'npx', args: ['-y', 'ghost'], disabled: true },
  }, catalog);

  assert.deepEqual(packages.map((pkg) => `${pkg.manager}:${pkg.name}`).sort(), ['npm:@playwright/mcp', 'uv:mempalace', 'uv:serena']);
  const playwright = packages.find((pkg) => pkg.server === 'playwright');
  // The spec as written, so a tagged launcher installs the tag the server runs.
  assert.equal(playwright?.spec, '@playwright/mcp@latest');
  assert.equal(playwright?.pin, null);
  const serena = packages.find((pkg) => pkg.server === 'serena');
  assert.equal(serena?.spec, 'git+https://github.com/oraios/serena');
  // A pin in mcp.json reaches the installer, which is what auto-update reads.
  assert.equal(serena?.pin, '0.4.1');
  // The binary path says nothing; the catalog entry of the same name does.
  assert.equal(packages.find((pkg) => pkg.server === 'mempalace')?.spec, 'mempalace');
});

test('the ledger survives a round trip and a failure never erases a good install', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'provision-ledger.json');
  assert.deepEqual(await readLedger(file), emptyLedger());

  const ledger = emptyLedger();
  recordInstalled(ledger, 'uv', 'serena', { spec: 'serena', version: '1.2.3' });
  await writeLedger(file, ledger);
  assert.equal((await readLedger(file)).packages.uv.serena.version, '1.2.3');

  // A later failure records the attempt but keeps the working version.
  recordFailure(ledger, 'uv', 'serena', 'serena', 'exit 1: boom');
  assert.equal(ledger.packages.uv.serena.status, 'installed');
  assert.equal(ledger.packages.uv.serena.version, '1.2.3');
  assert.equal(ledger.packages.uv.serena.lastAttempt?.status, 'failed');

  // An unreadable ledger means "nothing installed", never "delete things".
  await writeLedger(file, emptyLedger());
  const broken = join(root, 'broken.json');
  assert.deepEqual(await readLedger(broken), emptyLedger());
});

test('a failed install is recorded as failed and retried on the next run', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  const runner = scripted({ 'uv tool install -q serena': { code: 2, stderr: 'boom\nmissing dependency' } }, calls);

  const first = await provisionPackages({ manager: 'uv', packages: ['serena'], ledger, runner });
  assert.equal(first[0]?.status, 'failed');
  assert.match(String(first[0]?.error), /boom/u);
  assert.equal(ledger.packages.uv.serena.status, 'failed');
  assert.equal(ledger.packages.uv.serena.version, null);

  const attempts = calls.length;
  const second = await provisionPackages({ manager: 'uv', packages: ['serena'], ledger, runner });
  assert.equal(second[0]?.status, 'failed');
  assert.ok(calls.length > attempts, 'a failed package must be retried, not skipped as installed');
});

test('a successful install and verification records the concrete version', async () => {
  const ledger = emptyLedger();
  const runner = scripted({
    'uv tool install -q serena': { code: 0 },
    'uv tool list': { code: 0, stdout: 'serena v1.2.3\n' },
  }, []);

  const outcomes = await provisionPackages({ manager: 'uv', packages: ['serena'], ledger, runner });
  assert.equal(outcomes[0]?.status, 'installed');
  assert.equal(outcomes[0]?.version, '1.2.3');
  assert.equal(ledger.packages.uv.serena.status, 'installed');
  assert.equal(ledger.packages.uv.serena.version, '1.2.3');
});

test('a uv version is read from the distribution a spec name resolves to', async () => {
  const inventory = 'serena-agent v2.1.1.dev0\n- serena\n- serena-agent\n- serena-hooks\n';
  assert.equal(uvToolVersion(inventory, 'serena'), '2.1.1.dev0');
  assert.equal(uvToolVersion(inventory, 'serena-agent'), '2.1.1.dev0');
  assert.equal(uvToolVersion(inventory, 'serena-hooks'), '2.1.1.dev0');
  assert.equal(uvToolVersion(inventory, 'missing'), null);
  // Without a version on the header there is nothing to report.
  assert.equal(uvToolVersion('serena-agent\n- serena\n', 'serena'), null);

  // A spec that installs under another distribution name still records the
  // version the packages page needs to pin.
  const ledger = emptyLedger();
  const runner = scripted({ 'uv tool list': { code: 0, stdout: inventory } }, []);
  const outcomes = await provisionPackages({
    manager: 'uv',
    packages: ['git+https://github.com/oraios/serena'],
    ledger,
    runner,
  });
  assert.equal(outcomes[0]?.status, 'installed');
  assert.equal(outcomes[0]?.action, 'verified');
  assert.equal(outcomes[0]?.version, '2.1.1.dev0');
  assert.equal(ledger.packages.uv.serena.version, '2.1.1.dev0');
});

test('a pin is applied in the manager syntax', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  let verifications = 0;
  const runner: CommandRunner = async (command, args) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    if (line === 'uv tool list') {
      verifications += 1;
      return { code: 0, stdout: verifications === 1 ? 'serena v1.0.0\n' : 'serena v1.2.3\n', stderr: '' };
    }
    if (line === 'uv tool install -q serena==1.2.3') return { code: 0, stdout: '', stderr: '' };
    return { code: 1, stdout: '', stderr: `unexpected command: ${line}` };
  };

  await provisionPackages({ manager: 'uv', packages: ['serena'], ledger, runner, pins: { serena: '1.2.3' } });
  assert.ok(calls.includes('uv tool install -q serena==1.2.3'));
  assert.equal(ledger.packages.uv.serena.pin, '1.2.3');
});

test('verify-first leaves a healthy install alone instead of reinstalling it', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  const runner = scripted({ 'uv tool list': { code: 0, stdout: 'serena v1.2.3\n' } }, calls);

  const outcomes = await provisionPackages({ manager: 'uv', packages: ['serena'], ledger, runner });
  assert.equal(outcomes[0]?.status, 'installed');
  assert.equal(outcomes[0]?.action, 'verified');
  assert.equal(calls.some((line) => line.startsWith('uv tool install')), false, 'a verified package must not be reinstalled');
  assert.equal(ledger.packages.uv.serena.version, '1.2.3');
});

test('an install that exits 0 but leaves the package absent is a failure', async () => {
  const ledger = emptyLedger();
  const runner = scripted({
    'uv tool install -q serena': { code: 0 },
    // `uv tool list` exits 0 on an empty tool set; exit status alone is not proof.
    'uv tool list': { code: 0, stdout: 'No tools installed\n' },
  }, []);

  const outcomes = await provisionPackages({ manager: 'uv', packages: ['serena'], ledger, runner });
  assert.equal(outcomes[0]?.status, 'failed');
  assert.equal(ledger.packages.uv.serena.status, 'failed');
});

test('auto-update moves unpinned packages and leaves pinned ones alone', async () => {
  const ledger = emptyLedger();
  recordInstalled(ledger, 'uv', 'pinned-one', { spec: 'pinned-one', version: '1.0.0', pin: '1.0.0' });
  recordInstalled(ledger, 'uv', 'free-one', { spec: 'free-one', version: '1.0.0' });
  const calls: string[] = [];
  const lines: string[] = [];
  const runner = scripted({
    'uv tool upgrade -q free-one': { code: 0 },
    'uv tool list': { code: 0, stdout: 'free-one v2.0.0\n' },
  }, calls);

  const outcomes = await autoUpdatePackages({ manager: 'uv', ledger, runner, log: (line) => lines.push(line) });
  assert.equal(outcomes.length, 1);
  assert.equal(calls.some((line) => line.includes('pinned-one')), false);
  assert.equal(ledger.packages.uv['free-one'].version, '2.0.0');
  assert.ok(lines.some((line) => /pinned to 1\.0\.0/u.test(line)));
  assert.ok(lines.some((line) => /1\.0\.0 -> 2\.0\.0/u.test(line)));
});

test('a uv tool missing from the inventory is reinstalled instead of failing forever', async () => {
  const ledger = emptyLedger();
  recordInstalled(ledger, 'uv', 'serena', { spec: 'serena', version: '1.0.0' });
  const calls: string[] = [];
  const runner = scripted({
    'uv tool upgrade -q serena': {
      code: 1,
      stderr: 'error: Failed to upgrade serena | cause: `serena` is not installed; run `uv tool install serena` to install',
    },
    'uv tool install -q serena': { code: 0 },
    'uv tool list': { code: 0, stdout: 'serena v2.0.0\n' },
  }, calls);

  const outcomes = await autoUpdatePackages({ manager: 'uv', ledger, runner });
  assert.equal(outcomes[0]?.status, 'installed');
  assert.ok(calls.includes('uv tool install -q serena'), 'a missing tool must be installed, not just upgraded');
  assert.equal(ledger.packages.uv.serena.version, '2.0.0');
  assert.equal(ledger.packages.uv.serena.lastAttempt, undefined);
});

test('a git-installed uv tool is upgraded under the name uv registered', async () => {
  const ledger = emptyLedger();
  const spec = 'git+https://github.com/oraios/serena';
  recordInstalled(ledger, 'uv', 'serena', { spec, version: '0.1.4' });
  const calls: string[] = [];
  // uv registers the distribution by its project name and lists the commands
  // it exposes underneath, which is where the spec name shows up.
  const runner = scripted({
    'uv tool list': { code: 0, stdout: 'serena-agent v0.1.4\n- serena\n- serena-agent\n' },
    'uv tool upgrade -q serena-agent': { code: 0 },
  }, calls);

  const outcomes = await autoUpdatePackages({ manager: 'uv', ledger, runner });
  assert.equal(outcomes[0]?.status, 'installed');
  assert.ok(calls.includes('uv tool upgrade -q serena-agent'), 'the registered name is what uv upgrades');
  assert.equal(calls.includes('uv tool upgrade -q serena'), false);
  assert.equal(calls.some((line) => line.startsWith('uv tool install')), false, 'an installed tool must not be reinstalled');
  assert.equal(ledger.packages.uv.serena.status, 'installed');
});

test('aqua verification checks the installed binary, not a config-less aqua list', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  const runner: CommandRunner = async (command, args) => {
    calls.push([command, ...args].join(' '));
    if (command === 'install-github-app') return { code: 0, stdout: '', stderr: '' };
    if (command === 'sh') {
      assert.equal(args[0], '-c');
      assert.deepEqual(args.slice(2), ['sh', 'jadx', 'skylot/jadx']);
      return { code: 0, stdout: '/data/bin/jadx\n{"skylot/jadx": "1.5.1"}\n', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected command: ${command}` };
  };

  const outcomes = await provisionPackages({ manager: 'aqua', packages: ['skylot/jadx'], ledger, runner });
  assert.equal(outcomes[0]?.status, 'installed');
  assert.equal(ledger.packages.aqua['skylot/jadx'].status, 'installed');
  assert.ok(calls.some((line) => line.startsWith('sh -c')));
});

test('a binary the image already ships is not reported as an aqua install', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  const runner: CommandRunner = async (command, args) => {
    calls.push([command, ...args].join(' '));
    if (command === 'install-github-app') return { code: 1, stdout: '', stderr: 'unknown package: zoxide' };
    // What the verifier sees on a machine where the tool predates the request.
    if (command === 'sh') return { code: 0, stdout: '/usr/bin/zoxide\n', stderr: '' };
    return { code: 1, stdout: '', stderr: `unexpected command: ${command}` };
  };

  const outcomes = await provisionPackages({ manager: 'aqua', packages: ['zoxide'], ledger, runner });
  assert.equal(outcomes[0]?.status, 'failed', 'a PATH hit with no recorded release is not an install');
  assert.equal(ledger.packages.aqua.zoxide.status, 'failed');
  assert.ok(calls.some((line) => line === 'install-github-app zoxide'), 'the install is attempted instead of skipped');
});

test('a rate-limited update check leaves an installed package installed', async () => {
  const ledger = emptyLedger();
  recordInstalled(ledger, 'aqua', 'skylot/jadx', { spec: 'skylot/jadx', version: null });
  const lines: string[] = [];
  const runner: CommandRunner = async (command, args) => {
    if (command === 'install-github-app') {
      // What GitHub answers for an anonymous release lookup once the quota is spent.
      return { code: 1, stdout: '', stderr: '==> [ERROR] Could not fetch release info for skylot/jadx: HTTP Error 403: rate limit exceeded' };
    }
    if (command === 'sh') {
      assert.deepEqual(args.slice(2), ['sh', 'jadx', 'skylot/jadx']);
      return { code: 0, stdout: '/data/bin/jadx\n{"skylot/jadx": "1.5.1"}\n', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected command: ${command}` };
  };

  const outcomes = await autoUpdatePackages({ manager: 'aqua', ledger, runner, log: (line) => lines.push(line) });
  assert.equal(outcomes[0]?.status, 'installed');
  assert.equal(ledger.packages.aqua['skylot/jadx'].status, 'installed');
  assert.equal(ledger.packages.aqua['skylot/jadx'].lastAttempt, undefined, 'a failed release lookup is not a failed install');
  assert.ok(lines.some((line) => /update check failed/u.test(line)));
});

test('a provisioning state left behind by a dead writer is not reported as running', () => {
  const fresh = new Date().toISOString();
  assert.equal(provisionStateIsLive({ running: true, startedAt: fresh, completed: 0, failed: 0, pid: process.pid }), true);
  assert.equal(
    provisionStateIsLive({ running: true, startedAt: fresh, completed: 0, failed: 0, pid: 999999 }),
    false,
    'a restarted container leaves a pid that no longer exists',
  );
  assert.equal(
    provisionStateIsLive({
      running: true,
      startedAt: fresh,
      updatedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      completed: 0,
      failed: 0,
    }),
    false,
    'no heartbeat for an hour is stale even without a pid',
  );
  assert.equal(provisionStateIsLive({ running: false, completed: 0, failed: 0 }), false);
});

test('a pip package installs over Debian\'s externally-managed marker', () => {
  // Debian 13 ships Python with EXTERNALLY-MANAGED, which makes uv refuse a
  // --system install: every pip row failed with the pipx hint instead of
  // installing. The verification has to read the same interpreter, or a good
  // install is recorded as missing.
  const parsed = parsePackageSpec('pymobiledevice3');
  assert.deepEqual(installCommand('pip', parsed, null).args, [
    'pip', 'install', '-q', '--system', '--break-system-packages', 'pymobiledevice3',
  ]);
  assert.deepEqual(verifyCommand('pip', parsed.name).args, ['pip', 'show', '--system', 'pymobiledevice3']);
  assert.deepEqual(uninstallCommand('pip', parsed.name).args, [
    'pip', 'uninstall', '--system', '--break-system-packages', 'pymobiledevice3',
  ]);
});

test('the ledger lives under the config mount, not the data volume', () => {
  assert.equal(
    ledgerFilePath({ GJC_WORKER_AGENT_DIR: '/root/.gjc/agent' }),
    '/root/.gjc/app/provision-ledger.json',
  );
  assert.equal(ledgerFilePath({ GJC_PROVISION_LEDGER: '/tmp/custom.json' }), '/tmp/custom.json');
});


test('recent successful boot updates are skipped but expired checks still run', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  const checked = '2026-11-29T10:00:00.000Z';
  const runner = scripted({
    'npm install -g --no-fund --no-audit demo@latest': { code: 0 },
    'npm ls -g --json --depth=0 demo': { code: 0, stdout: '{"dependencies":{"demo":{"version":"1.2.3"}}}' },
  }, calls);
  recordInstalled(ledger, 'npm', 'demo', { spec: 'demo', version: '1.2.3', at: checked });
  await autoUpdatePackages({ manager: 'npm', ledger, runner, now: () => checked, recentCheckMs: 3600000 });
  assert.equal(ledger.packages.npm.demo.autoCheckedAt, checked);
  calls.length = 0;
  recordInstalled(ledger, 'npm', 'demo', { spec: 'demo', version: '1.2.3' });
  await autoUpdatePackages({ manager: 'npm', ledger, runner, now: () => '2026-11-29T10:30:00.000Z', recentCheckMs: 3600000 });
  assert.equal(calls.length, 0);
  await autoUpdatePackages({ manager: 'npm', ledger, runner, now: () => '2026-11-29T11:01:00.000Z', recentCheckMs: 3600000 });
  assert.ok(calls.includes('npm install -g --no-fund --no-audit demo@latest'));
});

test('new packages do not immediately run a redundant automatic upgrade', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  recordInstalled(ledger, 'npm', 'demo', { spec: 'demo', version: '1.2.3' });
  await autoUpdatePackages({ manager: 'npm', ledger, runner: scripted({}, calls),
    freshlyInstalled: new Set(['demo']), recentCheckMs: 3600000 });
  assert.deepEqual(calls, []);
  assert.ok(ledger.packages.npm.demo.autoCheckedAt);
});


test('automatic npm updates batch registry packages and verify each result', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  for (const name of ['alpha', 'beta']) recordInstalled(ledger, 'npm', name, { spec: name, version: '1.0.0' });
  recordInstalled(ledger, 'npm', 'pinned', { spec: 'pinned', version: '1.0.0', pin: '1.0.0' });
  const runner = scripted({
    'npm install -g --no-fund --no-audit alpha@latest beta@latest': { code: 0 },
    'npm ls -g --json --depth=0 alpha': { code: 0, stdout: '{"dependencies":{"alpha":{"version":"2.0.0"}}}' },
    'npm ls -g --json --depth=0 beta': { code: 0, stdout: '{"dependencies":{"beta":{"version":"2.0.0"}}}' },
  }, calls);
  const outcomes = await autoUpdatePackages({ manager: 'npm', ledger, runner });
  assert.equal(outcomes.length, 2);
  assert.ok(outcomes.every((item) => item.status === 'installed' && item.version === '2.0.0'));
  assert.equal(calls.filter((line) => line.startsWith('npm install')).length, 1);
  assert.equal(ledger.packages.npm.pinned.version, '1.0.0');
});

test('failed pip batch falls back to individual updates', async () => {
  const ledger = emptyLedger();
  const calls: string[] = [];
  for (const name of ['alpha', 'beta']) recordInstalled(ledger, 'pip', name, { spec: name, version: '1.0.0' });
  const runner = scripted({
    'uv pip install -q --system --break-system-packages --upgrade alpha beta': { code: 1 },
    'uv pip install -q --system --break-system-packages --upgrade alpha': { code: 0 },
    'uv pip install -q --system --break-system-packages --upgrade beta': { code: 0 },
    'uv pip show --system alpha': { code: 0, stdout: 'Version: 2.0.0\n' },
    'uv pip show --system beta': { code: 0, stdout: 'Version: 2.0.0\n' },
  }, calls);
  const outcomes = await autoUpdatePackages({ manager: 'pip', ledger, runner });
  assert.equal(outcomes.length, 2);
  assert.ok(outcomes.every((item) => item.status === 'installed' && item.version === '2.0.0'));
  assert.equal(calls.filter((line) => line.startsWith('uv pip install')).length, 3);
});


test('shell installer provisions a named HTTPS script and verifies its persistent executable', async () => {
  const spec = 'agy=https://antigravity.google/cli/install.sh';
  const calls: string[][] = [];
  let installed = false;
  const runner: CommandRunner = async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'bash') { installed = true; return { code: 0, stdout: '', stderr: '' }; }
    return { code: installed ? 0 : 1, stdout: installed ? 'agy 1.5.20' : '', stderr: '' };
  };
  const ledger = emptyLedger();
  const options = { manager: 'shell' as const, packages: [spec], ledger, runner };
  const first = await provisionPackages(options);
  assert.equal(first[0].version, '1.5.20');
  assert.equal(ledger.packages.shell.agy.spec, spec);
  assert.deepEqual(calls[1].slice(-2), ['agy', 'https://antigravity.google/cli/install.sh']);
  const second = await provisionPackages(options);
  assert.equal(second[0].action, 'verified');
  assert.equal(calls.filter((call) => call[0] === 'bash').length, 1);
  assert.throws(() => installCommand('shell', parsePackageSpec('agy=http://example.com/install.sh'), null), /Invalid shell/u);
  assert.throws(() => uninstallCommand('shell', '../agy'), /Invalid shell/u);
  assert.deepEqual(uninstallCommand('shell', 'agy').args.slice(-1), ['agy']);
});


test('shell URL input resolves the official AGY executable and preserves explicit names', () => {
  assert.deepEqual(shellInstallerSpec('https://antigravity.google/cli/install.sh'), { name: 'agy', url: 'https://antigravity.google/cli/install.sh' });
  assert.deepEqual(shellInstallerSpec('https://example.com/tool/install.sh'), { name: 'tool', url: 'https://example.com/tool/install.sh' });
  assert.deepEqual(shellInstallerSpec('custom=https://example.com/install.sh'), { name: 'custom', url: 'https://example.com/install.sh' });
});
