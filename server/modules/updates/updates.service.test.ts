import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { emptyLedger, recordInstalled, writeLedger, type CommandRunner } from '../mcp/index.js';

import { UpdatesService, isNewerVersion } from './updates.service.js';

type Reply = { code: number; stdout?: string; stderr?: string };

function scripted(replies: Record<string, Reply>, calls: string[]): CommandRunner {
  return async (command, args) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    const reply = replies[line] ?? { code: 1, stdout: '', stderr: `unexpected command: ${line}` };
    return { code: reply.code, stdout: reply.stdout ?? '', stderr: reply.stderr ?? '' };
  };
}

async function workspace(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'updates-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const GJC_RELEASE = 'https://api.github.com/repos/Yeachan-Heo/gajae-code/releases/latest';
const DOWNLOAD = 'https://example.test/gjc-linux-x64';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type FetchRoute = (url: string) => Response | Promise<Response>;

function fetcher(routes: Record<string, FetchRoute | Response>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch: ${url}`);
    // A fixed response is cloned per call: a check and a download can both ask
    // for the same URL, and a consumed body cannot be read twice.
    return route instanceof Response ? route.clone() : route(url);
  }) as typeof fetch;
}

function ledgerWith(seed: (ledger: ReturnType<typeof emptyLedger>) => void): ReturnType<typeof emptyLedger> {
  const ledger = emptyLedger();
  seed(ledger);
  return ledger;
}

async function writeVersion(root: string, version: string): Promise<void> {
  await writeFile(join(root, '.gjc_version'), `${version}\n`, 'utf8');
}

function baseOptions(root: string, overrides: Record<string, unknown> = {}) {
  return {
    env: { GITHUB_TOKEN: '' },
    ledgerPath: join(root, 'ledger.json'),
    binDir: root,
    restartAvailable: () => true,
    ...overrides,
  };
}

test('version comparison ignores unknown formats and leading tags', () => {
  assert.equal(isNewerVersion('1.2.4', '1.2.3'), true);
  assert.equal(isNewerVersion('v0.17.0', 'v0.16.4'), true);
  assert.equal(isNewerVersion('1.2.3', '1.2.3'), false);
  assert.equal(isNewerVersion('1.2.2', '1.2.3'), false);
  assert.equal(isNewerVersion('2026-11-01', '2026-10-01'), false, 'a date tag is not a version');
  assert.equal(isNewerVersion('abc123', '1.2.3'), false);
});

test('the check reports newer packages and the GJC CLI, and skips pinned rows', async (t) => {
  const root = await workspace(t);
  const ledger = ledgerWith((draft) => {
    recordInstalled(draft, 'uv', 'serena', { spec: 'serena', version: '1.2.3' });
    recordInstalled(draft, 'npm', 'typescript', { spec: 'typescript', version: '5.0.0', pin: '5.0.0' });
    recordInstalled(draft, 'aqua', 'skylot/jadx', { spec: 'skylot/jadx', version: 'v1.5.0' });
    recordInstalled(draft, 'apt', 'jq', { spec: 'jq', version: '1.6-2' });
    recordInstalled(draft, 'pip', 'requests', { spec: 'requests', version: '2.31.0' });
  });
  await writeLedger(join(root, 'ledger.json'), ledger);
  await writeVersion(root, 'v0.16.4');

  const calls: string[] = [];
  const service = new UpdatesService(baseOptions(root, {
    runner: scripted({
      'apt-get --just-print upgrade': {
        code: 0,
        stdout: 'Inst jq [1.6-2] (1.7-1 Debian:12.5/stable [amd64])\nConf jq (1.7-1 Debian:12.5/stable [amd64])\n',
      },
    }, calls),
    registry: {
      latestVersion: async (manager: 'npm' | 'pypi', name: string) => {
        if (manager === 'pypi' && name === 'serena') return '1.3.0';
        if (manager === 'pypi' && name === 'requests') return '2.31.0';
        if (manager === 'npm' && name === 'typescript') return '9.9.9';
        return null;
      },
    },
    fetchImpl: fetcher({
      [GJC_RELEASE]: json({ tag_name: 'v0.17.0', assets: [{ name: 'gjc-linux-x64', browser_download_url: DOWNLOAD }] }),
      'https://api.github.com/repos/skylot/jadx/releases/latest': json({ tag_name: 'v1.6.0' }),
    }),
  }));

  const check = await service.check();
  assert.deepEqual(check.candidates.map((candidate) => candidate.key), [
    'gjc', 'apt:jq', 'uv:serena', 'aqua:skylot/jadx',
  ]);
  assert.equal(check.candidates[0]?.currentVersion, 'v0.16.4');
  assert.equal(check.candidates[0]?.latestVersion, 'v0.17.0');
  assert.equal(check.candidates.find((candidate) => candidate.key === 'apt:jq')?.latestVersion, '1.7-1');
  assert.equal(
    check.candidates.some((candidate) => candidate.key === 'npm:typescript'),
    false,
    'a pinned package is deliberately old and is never offered',
  );
  assert.deepEqual(check.gjc, { installed: 'v0.16.4', latest: 'v0.17.0' });
  assert.deepEqual(check.warnings, []);
});

test('a source that cannot answer is reported instead of reading as up to date', async (t) => {
  const root = await workspace(t);
  const ledger = ledgerWith((draft) => {
    recordInstalled(draft, 'npm', 'typescript', { spec: 'typescript', version: '5.0.0' });
  });
  await writeLedger(join(root, 'ledger.json'), ledger);

  const service = new UpdatesService(baseOptions(root, {
    runner: scripted({}, []),
    registry: { latestVersion: async () => { throw new Error('registry offline'); } },
    fetchImpl: fetcher({}),
  }));

  const check = await service.check();
  assert.deepEqual(check.candidates, []);
  assert.equal(check.warnings.some((warning) => /registry offline/u.test(warning)), true);
  assert.equal(check.gjc, null);
});

test('the check is cached until forced', async (t) => {
  const root = await workspace(t);
  await writeLedger(join(root, 'ledger.json'), ledgerWith((draft) => {
    recordInstalled(draft, 'npm', 'typescript', { spec: 'typescript', version: '5.0.0' });
  }));
  let lookups = 0;
  const service = new UpdatesService(baseOptions(root, {
    runner: scripted({}, []),
    registry: { latestVersion: async () => { lookups += 1; return '5.1.0'; } },
    fetchImpl: fetcher({}),
  }));

  await service.check();
  await service.check();
  assert.equal(lookups, 1, 'a five-minute poll must not become a registry request');
  await service.check(true);
  assert.equal(lookups, 2);
});

test('applying updates every candidate, installs the CLI release and asks to restart', async (t) => {
  const root = await workspace(t);
  await writeLedger(join(root, 'ledger.json'), ledgerWith((draft) => {
    recordInstalled(draft, 'uv', 'serena', { spec: 'serena', version: '1.2.3' });
    recordInstalled(draft, 'apt', 'jq', { spec: 'jq', version: '1.6-2' });
  }));
  await writeVersion(root, 'v0.16.4');

  const upgrades: string[] = [];
  const service = new UpdatesService(baseOptions(root, {
    runner: scripted({
      'apt-get --just-print upgrade': { code: 0, stdout: 'Inst jq [1.6-2] (1.7-1 stable [amd64])\n' },
    }, []),
    registry: {
      latestVersion: async (manager: 'npm' | 'pypi', name: string) => (
        manager === 'pypi' && name === 'serena' ? '1.3.0' : null
      ),
    },
    fetchImpl: fetcher({
      [GJC_RELEASE]: json({ tag_name: 'v0.17.0', assets: [{ name: 'gjc-linux-x64', browser_download_url: DOWNLOAD }] }),
      [DOWNLOAD]: () => new Response(new Uint8Array([7, 8, 9])),
    }),
    packages: {
      upgrade: async (manager: string, name: string) => {
        upgrades.push(`${manager}:${name}`);
        return { version: '1.3.0' };
      },
    },
  }));

  const started = await service.apply();
  for (let attempt = 0; attempt < 200 && service.jobView().status === 'running'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const job = service.jobView();

  assert.notEqual(started.id, 'idle', 'apply returns the job it queued');
  assert.equal(job.status, 'done');
  assert.equal(job.restartRequired, true, 'a running worker keeps the old CLI executable');
  assert.deepEqual(job.items.map((item) => [item.key, item.status]), [
    ['gjc', 'updated'], ['apt:jq', 'updated'], ['uv:serena', 'updated'],
  ]);
  assert.deepEqual(upgrades, ['apt:jq', 'uv:serena']);
  assert.equal(await readFile(join(root, '.gjc_version'), 'utf8'), 'v0.17.0\n');
  assert.deepEqual([...await readFile(join(root, 'gjc-standalone'))], [7, 8, 9]);
});

test('one failed upgrade is reported and the remaining updates still run', async (t) => {
  const root = await workspace(t);
  await writeLedger(join(root, 'ledger.json'), ledgerWith((draft) => {
    recordInstalled(draft, 'uv', 'serena', { spec: 'serena', version: '1.2.3' });
    recordInstalled(draft, 'apt', 'jq', { spec: 'jq', version: '1.6-2' });
  }));

  const service = new UpdatesService(baseOptions(root, {
    runner: scripted({
      'apt-get --just-print upgrade': { code: 0, stdout: 'Inst jq [1.6-2] (1.7-1 stable [amd64])\n' },
      'gjc --version': { code: 1, stderr: 'not found' },
    }, []),
    registry: { latestVersion: async () => '1.3.0' },
    fetchImpl: fetcher({}),
    packages: {
      upgrade: async (manager: string) => {
        if (manager === 'apt') throw new Error('apt is locked');
        return { version: '1.3.0' };
      },
    },
  }));

  await service.apply();
  for (let attempt = 0; attempt < 200 && service.jobView().status === 'running'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const job = service.jobView();

  assert.equal(job.status, 'done');
  assert.equal(job.restartRequired, false);
  const jq = job.items.find((item) => item.key === 'apt:jq');
  assert.equal(jq?.status, 'failed');
  assert.match(jq?.error ?? '', /apt is locked/u);
  assert.equal(job.items.find((item) => item.key === 'uv:serena')?.status, 'updated');
});

test('restart is refused where nothing supervises the server', async (t) => {
  const root = await workspace(t);
  const service = new UpdatesService(baseOptions(root, { restartAvailable: () => false, restart: () => { throw new Error('should not run'); } }));
  assert.throws(() => service.restart(), /supervisor/u);
});

test('the route module mounts without touching the network', () => {
  const source = readFileSync(new URL('./updates.routes.ts', import.meta.url), 'utf8');
  assert.match(source, /router\.post\('\/apply'/u);
  assert.match(source, /router\.post\('\/restart'/u);
});


test('a busy package lock suppresses stale candidates until provisioning releases it', async (t) => {
  if (process.platform !== 'linux') return;
  const root = await workspace(t);
  const previous = process.env.GJC_PACKAGE_LOCK_FILE;
  process.env.GJC_PACKAGE_LOCK_FILE = join(root, 'package.lock');
  t.after(() => {
    if (previous === undefined) delete process.env.GJC_PACKAGE_LOCK_FILE;
    else process.env.GJC_PACKAGE_LOCK_FILE = previous;
  });
  const { withPackageLock } = await import('../mcp/index.js');
  await writeVersion(root, 'v0.16.4');
  const service = new UpdatesService(baseOptions(root, {
    fetchImpl: fetcher({ [GJC_RELEASE]: json({ tag_name: 'v0.17.0' }) }),
  }));
  await withPackageLock(async () => {
    const check = await service.check();
    assert.equal(check.busy, true);
    assert.deepEqual(check.candidates, []);
    await assert.rejects(service.apply(), /provisioning is still running/u);
  });
  const check = await service.check();
  assert.equal(check.busy, undefined);
  assert.equal(check.candidates[0]?.key, 'gjc');
});

test('automatic updates queue once per confirmed release set and respect pending restart', async t => {
  const root = await workspace(t);
  const service = new UpdatesService(baseOptions(root));
  const candidate = { key: 'uv:test-tool', kind: 'package' as const, manager: 'uv' as const, name: 'test-tool', label: 'Test tool', currentVersion: '1.0.0', latestVersion: '2.0.0' };
  let attempts = 0;
  service.check = async () => ({ checkedAt: '', candidates: [candidate], gjc: null, warnings: [] });
  service.apply = async () => { attempts++; return service.jobView(); };
  await service.applyAutomatically();
  await service.applyAutomatically();
  assert.equal(attempts, 1, 'polls do not repeatedly install an unchanged release');
  candidate.latestVersion = '3.0.0';
  await service.applyAutomatically();
  assert.equal(attempts, 2, 'a newly confirmed release can install');
  service.jobView().restartRequired = true;
  candidate.latestVersion = '4.0.0';
  assert.equal(await service.applyAutomatically(), null);
  assert.equal(attempts, 2);
});

test('automatic updates wait while the provisioner owns the package lock', async t => {
  const root = await workspace(t);
  const service = new UpdatesService(baseOptions(root));
  service.check = async () => ({ checkedAt: '', candidates: [], gjc: null, warnings: [], busy: true });
  service.apply = async () => { throw new Error('must not install'); };
  assert.equal(await service.applyAutomatically(), null);
});
