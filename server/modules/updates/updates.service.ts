import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  createRegistryClient,
  PackageLockBusyError,
  ledgerFilePath,
  normalizePin,
  parsePackageSpec,
  readLedger,
  spawnCommandRunner,
  withPackageLock,
  type CommandRunner,
  type InstallManager,
} from '../mcp/index.js';
import { msSinceLastChatActivity } from '../../shared/chat-activity.js';

import { isNewerRelease } from './update-version.js';


/**
 * The release the container's entrypoint installs the standalone CLI from.
 * `INSTALL_GJC_CLI` creates `/data/bin/gjc`, and this module keeps that binary
 * (and its version marker) on the same path the entrypoint uses.
 */
const GJC_REPOSITORY = 'Yeachan-Heo/gajae-code';
const GJC_ASSET = 'gjc-linux-x64';
const GJC_VERSION_FILE = '.gjc_version';
const GJC_STANDALONE = 'gjc-standalone';

/** A check is a handful of registry and GitHub calls; do not repeat it per poll. */
const CHECK_TTL_MS = 5 * 60_000;
const APT_CHECK_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
/**
 * The CLI update drops every live chat socket when it restarts the server.
 * Hold it until no one has sent or steered a chat message for this long; a
 * normal package update (no restart) is never delayed by this.
 */
const GJC_RESTART_IDLE_MS = 60 * 60_000;

const MANUAL_MANAGERS: readonly InstallManager[] = ['uv', 'pip', 'npm', 'aqua', 'apt'];

export type UpdateCandidate = {
  key: string;
  kind: 'package' | 'gjc';
  manager?: InstallManager;
  name: string;
  /** What a row shows: the package name, or `gjc` for the CLI. */
  label: string;
  currentVersion: string | null;
  latestVersion: string;
};

export type UpdateCheck = {
  checkedAt: string;
  candidates: UpdateCandidate[];
  /** Present when a CLI is installed here; null when there is nothing to update. */
  gjc: { installed: string | null; latest: string | null } | null;
  /** Sources that could not answer, so "no updates" is not claimed on their behalf. */
  warnings: string[];
  /** The boot provisioner or another package operation owns the mutation lock. */
  busy?: boolean;
};

export type UpdateJobItem = UpdateCandidate & {
  status: 'pending' | 'running' | 'updated' | 'failed';
  updatedVersion: string | null;
  error?: string;
};

export type UpdateJob = {
  id: string;
  status: 'idle' | 'running' | 'done' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  items: UpdateJobItem[];
  /** The CLI is the one component a running worker keeps loaded; see `apply`. */
  restartRequired: boolean;
  error?: string;
};

type RegistryLike = { latestVersion(manager: 'npm' | 'pypi', name: string): Promise<string | null> };
type PackageUpgrader = { upgrade(manager: InstallManager, name: string): Promise<{ version: string | null }> };
type FetchLike = typeof fetch;

export type UpdatesServiceOptions = {
  env?: NodeJS.ProcessEnv;
  runner?: CommandRunner;
  registry?: RegistryLike;
  fetchImpl?: FetchLike;
  packages?: PackageUpgrader;
  ledgerPath?: string;
  binDir?: string;
  now?: () => number;
  ttlMs?: number;
  /** True only where something supervises the server and restarts it after exit. */
  restartAvailable?: () => boolean;
  /** Injected in tests; the default asks the process to terminate gracefully. */
  restart?: () => void;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const isNewerVersion = isNewerRelease;

function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); },
    );
  });
}

/**
 * Reads the installed packages and the CLI, then names only what has a newer
 * release. Automatic installs and explicit retries share the same upgrade
 * paths and package lock as Settings -> Packages.
 */
export class UpdatesService {
  private readonly env: NodeJS.ProcessEnv;
  private readonly runner: CommandRunner;
  private readonly registry: RegistryLike;
  private readonly fetchImpl: FetchLike;
  private packages: PackageUpgrader | null;
  private readonly binDir: string;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly restartAvailableFn: () => boolean;
  private cached: UpdateCheck | null = null;
  private cachedAt = 0;
  private checking: Promise<UpdateCheck> | null = null;
  private job: UpdateJob = {
    id: 'idle', status: 'idle', startedAt: null, finishedAt: null, items: [], restartRequired: false,
  };

  constructor(private readonly options: UpdatesServiceOptions = {}) {
    this.env = { ...process.env, ...(options.env ?? {}) };
    this.runner = options.runner ?? spawnCommandRunner();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.registry = options.registry ?? createRegistryClient({ fetchImpl: this.fetchImpl });
    this.packages = options.packages ?? null;
    this.binDir = options.binDir ?? this.env.GJC_CLI_BIN_DIR ?? '/data/bin';
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? CHECK_TTL_MS;
    // The entrypoint supervises `node cli.js start` in a loop, so terminating
    // this process makes it start again. In a dev or desktop run nothing does
    // that, and offering a restart would just stop the app.
    this.restartAvailableFn = options.restartAvailable
      ?? (() => existsSync('/.dockerenv') && existsSync('/opt/gajae-app/dist-server'));
  }

  private ledgerFile(): string {
    return this.options.ledgerPath ?? ledgerFilePath(this.env);
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  /** `packagesService` is resolved lazily so importing this module never starts anything. */
  private upgrader(): PackageUpgrader {
    this.packages ??= loadPackagesService();
    return this.packages;
  }

  jobView(): UpdateJob {
    return this.job;
  }

  restartAvailable(): boolean {
    return this.restartAvailableFn();
  }

  private automaticSignature = '';
  private automaticTimer: ReturnType<typeof setTimeout> | undefined;
  private automaticStopped = true;

  /** One attempt per confirmed release set; a failed install needs an explicit retry. */
  automaticEnabled(): boolean { return !['false', '0'].includes(String(this.env.AUTO_UPDATE ?? 'true').trim().toLowerCase()); }

  async applyAutomatically(): Promise<UpdateJob | null> {
    if (!this.automaticEnabled()) return null;
    if (this.job.status === 'running' || this.job.restartRequired) return null;
    const check = await this.check();
    if (check.busy || !check.candidates.length) return null;
    // The CLI update restarts the server and drops every live chat socket.
    // Hold it back until no one has sent/steered a chat message recently;
    // package updates never need a restart and are never delayed by this.
    const idleEnoughForRestart = msSinceLastChatActivity(this.now()) >= GJC_RESTART_IDLE_MS;
    const applicable = check.candidates.filter((item) => item.kind !== 'gjc' || idleEnoughForRestart);
    if (!applicable.length) return null;
    const runnable: UpdateCheck = { ...check, candidates: applicable };
    const signature = applicable.map(item => `${item.key}@${item.latestVersion}`).sort().join('|');
    if (signature === this.automaticSignature) return null;
    this.automaticSignature = signature;
    try {
      const job = this.queueUpdates(runnable);
      if (applicable.some((item) => item.kind === 'gjc')) this.restartAfterAutomaticCliUpdate(job);
      return job;
    }
    catch (error) {
      if (error instanceof PackageLockBusyError) this.automaticSignature = '';
      throw error;
    }
  }

  /**
   * No one is shown a restart prompt for the automatic path: the update was
   * only started because chat had already been idle for the full window, so
   * the restart happens on its own once the job settles, as long as nothing
   * started chatting again in the meantime and nothing else requested a run.
   */
  private restartAfterAutomaticCliUpdate(job: UpdateJob): void {
    const poll = setInterval(() => {
      if (this.job.id !== job.id || this.job.status === 'running') return;
      clearInterval(poll);
      if (this.job.status !== 'done' || !this.job.restartRequired) return;
      if (msSinceLastChatActivity(this.now()) < GJC_RESTART_IDLE_MS) return;
      try { this.restart(); }
      catch (error) { console.warn('[Updates] Automatic restart after CLI update failed:', messageOf(error)); }
    }, 1_000);
    poll.unref?.();
  }

  /** Container-owned polling also works when no web client is open. No restart is forced. */
  startAutomaticUpdates(): void {
    if (!this.automaticStopped || !this.restartAvailable() || !this.automaticEnabled()) return;
    this.automaticStopped = false;
    const tick = async () => {
      try { await this.applyAutomatically(); }
      catch (error) { console.warn('[Updates] Automatic update could not start:', error instanceof Error ? error.message : String(error)); }
      if (!this.automaticStopped) {
        this.automaticTimer = setTimeout(() => { void tick(); }, CHECK_TTL_MS);
        this.automaticTimer.unref?.();
      }
    };
    this.automaticTimer = setTimeout(() => { void tick(); }, 30_000);
    this.automaticTimer.unref?.();
  }

  stopAutomaticUpdates(): void {
    this.automaticStopped = true;
    clearTimeout(this.automaticTimer);
  }

  async check(force = false): Promise<UpdateCheck> {
    if (this.checking) return this.checking;
    this.checking = withPackageLock(async () => {
      if (!force && this.cached && this.now() - this.cachedAt < this.ttlMs) return this.cached;
      const check = await this.runCheck();
      this.cached = check;
      this.cachedAt = this.now();
      return check;
    }, 0).catch((error: unknown) => {
      if (!(error instanceof PackageLockBusyError)) throw error;
      // Never advertise or cache versions from a ledger being changed at boot.
      this.cached = null;
      this.cachedAt = 0;
      return { checkedAt: this.nowIso(), candidates: [], gjc: null, warnings: [], busy: true };
    }).finally(() => { this.checking = null; });
    return this.checking;
  }

  /** A failed check keeps the last good answer; it never reads as "up to date". */
  private async runCheck(): Promise<UpdateCheck> {
    const warnings: string[] = [];
    const candidates: UpdateCandidate[] = [];
    const ledger = await readLedger(this.ledgerFile());
    const apt = await this.aptUpgradable(ledger, warnings);

    const tasks: Array<Promise<void>> = [];
    for (const manager of MANUAL_MANAGERS) {
      for (const [name, entry] of Object.entries(ledger.packages[manager])) {
        // A failed row is not running; a pinned row is deliberately old, so an
        // update for it would only be undone by the pin.
        if (entry.status !== 'installed' || !entry.version || normalizePin(entry.pin)) continue;
        tasks.push((async () => {
          try {
            const latest = await this.latestFor(manager, name, entry, apt);
            if (!latest || !(manager === 'apt' ? latest !== entry.version : await this.newerFor(manager, latest, entry.version!))) return;
            candidates.push({
              key: `${manager}:${name}`,
              kind: 'package',
              manager,
              name,
              label: name,
              currentVersion: entry.version,
              latestVersion: latest,
            });
          } catch (error) {
            warnings.push(`${manager}:${name} — ${messageOf(error)}`);
          }
        })());
      }
    }
    await Promise.all(tasks);

    const gjc = await this.gjcState(warnings);
    if (gjc?.installed && gjc.latest && isNewerVersion(gjc.latest, gjc.installed)) {
      candidates.push({
        key: 'gjc',
        kind: 'gjc',
        name: 'gjc',
        label: 'GJC CLI',
        currentVersion: gjc.installed,
        latestVersion: gjc.latest,
      });
    }

    // Stable order: the CLI first, then by manager and name, so the popup does
    // not reshuffle between checks.
    candidates.sort((a, b) => (a.kind === b.kind
      ? a.label.localeCompare(b.label)
      : a.kind === 'gjc' ? -1 : 1));

    return { checkedAt: this.nowIso(), candidates, gjc, warnings };
  }

  private async newerFor(manager: InstallManager, latest: string, current: string): Promise<boolean> {
    if (manager !== 'pip' && manager !== 'uv') return isNewerVersion(latest, current);
    // PEP 440 includes epochs, post/dev releases and spellings SemVer cannot order.
    const result = await within(this.runner('python3', ['-c',
      'import sys\ntry: from packaging.version import Version\nexcept ImportError: from pip._vendor.packaging.version import Version\nprint("newer" if Version(sys.argv[1]) > Version(sys.argv[2]) else "current")', latest, current]), 5_000);
    if (!result || result.code !== 0) throw new Error('Python package version comparison is unavailable.');
    return result.stdout.trim() === 'newer';
  }

  private async latestFor(
    manager: InstallManager,
    name: string,
    entry: { spec: string; version: string | null },
    apt: Map<string, string>,
  ): Promise<string | null> {
    switch (manager) {
      case 'npm':
        return this.registry.latestVersion('npm', name);
      case 'uv':
      case 'pip': {
        // A git checkout has no registry version; PyPI is asked for the
        // distribution the spec names, which can differ from the binary.
        const spec = parsePackageSpec(entry.spec);
        if (spec.manager === 'git') return null;
        return this.registry.latestVersion('pypi', spec.name || name);
      }
      case 'aqua':
        return this.githubLatestTag(name);
      case 'apt':
        return apt.get(name) ?? null;
      case 'shell':
        // Arbitrary installer scripts have no common read-only version index.
        // Updates are available through the package's explicit Update action.
        return null;
      case 'android':
        // `sdkmanager --list` is a network round trip measured in tens of
        // seconds; checking it on every popup would make the check unusable.
        return null;
    }
  }

  private async aptUpgradable(ledger: Awaited<ReturnType<typeof readLedger>>, warnings: string[]): Promise<Map<string, string>> {
    const upgradable = new Map<string, string>();
    if (Object.keys(ledger.packages.apt).length === 0) return upgradable;
    const result = await within(this.runner('apt-get', ['--just-print', 'upgrade']), APT_CHECK_TIMEOUT_MS);
    if (!result) {
      warnings.push('apt — the upgrade check timed out');
      return upgradable;
    }
    if (result.code !== 0) {
      warnings.push('apt — the upgrade check failed');
      return upgradable;
    }
    for (const line of String(result.stdout ?? '').split(/\r?\n/u)) {
      // `Inst jq [1.6-2] (1.7-1 Debian:12.5/stable [amd64])`
      const match = /^Inst\s+(\S+)\s+\[[^\]]*\]\s+\((\S+)/u.exec(line);
      if (match?.[1] && match[2]) upgradable.set(match[1], match[2]);
    }
    return upgradable;
  }

  private async gjcState(warnings: string[]): Promise<UpdateCheck['gjc']> {
    const versionFile = path.join(this.binDir, GJC_VERSION_FILE);
    let installed: string | null = null;
    try {
      installed = (await readFile(versionFile, 'utf8')).trim() || null;
    } catch {
      installed = null;
    }
    if (!installed) {
      // A CLI installed by other means has no version marker; `--version` is
      // the only way to know it is there, and a hung binary is not an update.
      const result = await within(this.runner('gjc', ['--version']), 5_000);
      const output = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`;
      const match = /(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/u.exec(output);
      if (result?.code === 0 && match?.[1]) installed = match[1];
    }
    let latest: string | null = null;
    try {
      latest = await this.githubLatestTag(GJC_REPOSITORY);
    } catch (error) {
      warnings.push(`GJC CLI — ${messageOf(error)}`);
    }
    if (!installed && !latest) return null;
    return { installed, latest };
  }

  private async githubLatestTag(repository: string): Promise<string | null> {
    const response = await this.fetchImpl(`https://api.github.com/repos/${repository}/releases/latest`, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'gajae-app',
        ...(this.env.GITHUB_TOKEN ? { authorization: `Bearer ${this.env.GITHUB_TOKEN}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
    const body = await response.json() as { tag_name?: unknown };
    return typeof body.tag_name === 'string' && body.tag_name.trim() ? body.tag_name.trim() : null;
  }

  /** Starts the run and answers at once; the dialog polls `jobView()` for progress. */
  async apply(): Promise<UpdateJob> {
    if (this.job.status === 'running') throw new Error('An update is already running.');
    // Do not hold an HTTP request open behind a long boot install. A retry
    // after provisioning gets a fresh candidate list under the same lock.
    const check = await this.check(true);
    return this.queueUpdates(check);
  }

  private queueUpdates(check: UpdateCheck): UpdateJob {
    if (check.busy) throw new PackageLockBusyError();
    if (this.jobView().status === 'running') throw new Error('An update is already running.');
    if (check.candidates.length === 0) {
      throw new Error(check.warnings.length ? 'No updates could be confirmed; some update checks failed. Try again.' : 'There is nothing to update.');
    }
    const job: UpdateJob = {
      id: randomUUID(),
      status: 'running',
      startedAt: this.nowIso(),
      finishedAt: null,
      items: check.candidates.map((candidate) => ({
        ...candidate,
        status: 'pending' as const,
        updatedVersion: null,
      })),
      restartRequired: false,
    };
    this.job = job;
    // Answer with the queued state first; the run starts on the next turn so
    // the caller's 202 is not serialized from a job that is already half done.
    setTimeout(() => { void this.run(job); }, 0).unref?.();
    return job;
  }

  private async run(job: UpdateJob): Promise<void> {
    let failed = 0;
    for (const item of job.items) {
      item.status = 'running';
      try {
        if (item.kind === 'gjc') {
          item.updatedVersion = await withPackageLock(() => this.updateGjcCli());
        } else if (item.manager) {
          const row = await this.upgrader().upgrade(item.manager, item.name);
          item.updatedVersion = row.version;
        }
        item.status = 'updated';
      } catch (error) {
        failed += 1;
        item.status = 'failed';
        item.error = messageOf(error);
      }
    }
    // A restart is only needed for the CLI: a running worker keeps the
    // executable it started with, and every later run picks up the new one.
    // Packages updated in place are found by the next agent run already.
    job.restartRequired = job.items.some((item) => item.kind === 'gjc' && item.status === 'updated');
    job.status = job.items.length > 0 && failed === job.items.length ? 'failed' : 'done';
    job.finishedAt = this.nowIso();
    // The applied versions are what the next check should observe.
    this.cached = null;
    this.cachedAt = 0;
  }

  private async updateGjcCli(): Promise<string> {
    const release = await this.githubRelease();
    const asset = release.assets.find((entry) => entry.name === GJC_ASSET);
    if (!asset) throw new Error(`The latest GJC release has no ${GJC_ASSET} asset.`);
    const response = await this.fetchImpl(asset.url, {
      headers: {
        accept: 'application/octet-stream',
        'user-agent': 'gajae-app',
        ...(this.env.GITHUB_TOKEN ? { authorization: `Bearer ${this.env.GITHUB_TOKEN}` } : {}),
      },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`The GJC download returned HTTP ${response.status}.`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0) throw new Error('The GJC download was empty.');

    await mkdir(this.binDir, { recursive: true });
    const target = path.join(this.binDir, GJC_STANDALONE);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, bytes);
    await chmod(temporary, 0o755);
    // Rename last: a download interrupted above leaves the working binary be.
    await rename(temporary, target);
    await writeFile(path.join(this.binDir, GJC_VERSION_FILE), `${release.tag}\n`, 'utf8');
    return release.tag;
  }

  private async githubRelease(): Promise<{ tag: string; assets: Array<{ name: string; url: string }> }> {
    const response = await this.fetchImpl(`https://api.github.com/repos/${GJC_REPOSITORY}/releases/latest`, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'gajae-app',
        ...(this.env.GITHUB_TOKEN ? { authorization: `Bearer ${this.env.GITHUB_TOKEN}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
    const body = await response.json() as { tag_name?: unknown; assets?: unknown };
    const tag = typeof body.tag_name === 'string' ? body.tag_name.trim() : '';
    if (!tag) throw new Error('The GJC release has no tag.');
    const assets = Array.isArray(body.assets)
      ? body.assets.flatMap((entry: unknown) => {
        if (!entry || typeof entry !== 'object') return [];
        const value = entry as { name?: unknown; browser_download_url?: unknown };
        return typeof value.name === 'string' && typeof value.browser_download_url === 'string'
          ? [{ name: value.name, url: value.browser_download_url }]
          : [];
      })
      : [];
    return { tag, assets };
  }

  /**
   * The entrypoint's supervisor restarts `node cli.js start` after it exits.
   * SIGTERM runs the app's existing shutdown path before the supervisor loops.
   */
  restart(): void {
    if (this.job.status === 'running') throw new Error('An update is still running.');
    if (!this.restartAvailableFn()) {
      throw new Error('This app is not running under the container supervisor, so it cannot restart itself.');
    }
    if (this.options.restart) {
      this.options.restart();
      return;
    }
    setTimeout(() => process.kill(process.pid, 'SIGTERM'), 250).unref();
  }
}

/** Resolved on first use; `packagesService` imports the mcp layer this module reads. */
function loadPackagesService(): PackageUpgrader {
  // A static import would make the module graph load the installer before the
  // server has decided anything is enabled, and the require cycle packages ->
  // mcp -> updates is avoided by asking only when an upgrade is about to run.
  return {
    upgrade: async (manager, name) => {
      const { packagesService } = await import('../packages/index.js');
      return packagesService.upgrade(manager, name);
    },
  };
}

/** Exposed for the route layer, which returns both halves in one answer. */
export type UpdatesOverview = {
  check: UpdateCheck;
  job: UpdateJob;
  restartAvailable: boolean;
};

export const updatesService = new UpdatesService();
