#!/usr/bin/env node
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUN_VERSION = '1.4.0';
const RELEASE_BASE_URL = `https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}`;
const RELEASE_SIGNER = 'F3DCC08A8572C0749B3E18888EAB4D40A7B22B59';
const RELEASE_KEY = path.join(__dirname, 'desktop-runtime', 'keys', 'oven-sh-bun-release-key.asc');
/**
 * `binarySha256` is the extracted executable, not just the archive.
 *
 * A Bun that is already on disk used to be accepted on the strength of what
 * `bun --version` printed, which is a string any executable can print. The
 * binary that actually runs every `*.bun.test.ts` and the packaged worker is
 * now compared to the bytes this pin describes; the archive hash stays because
 * it is what a download is checked against before anything is extracted.
 */
const PLATFORMS = {
  'linux-x64': {
    archive: 'bun-linux-x64.zip',
    archiveSha256: '2d03fb5fb83ac8b567aca0a281b2ce1a1a19d488f56c2968d88c3f25e92fe452',
    binary: 'bun-linux-x64/bun',
    binarySha256: '33d56b070be6a9e3da0ab013038b43d1645d0534ca811ecdba4472599117eb4b',
  },
  'darwin-x64': {
    archive: 'bun-darwin-x64.zip',
    archiveSha256: '1d0211b8f1dc991182344687ad15e72ee86f154845a5f7fa477994cd341dd9b0',
    binary: 'bun-darwin-x64/bun',
    binarySha256: 'ca8a18d0116d7b6b19f53bb0d8c48e487c0757cab4dc3f4f8cc5e43a44cd75d8',
  },
  'win32-x64': {
    archive: 'bun-windows-x64.zip',
    archiveSha256: 'e6f093d39da486b20262ca8cdd5ed6a9e8bc9c2f275b78e6d3a0c5b28cc95901',
    binary: 'bun-windows-x64/bun.exe',
    binarySha256: '627d2e4775c24bdedee2cd7ccc18dcadae061e5345274ab6e3c4c797927bfb8f',
  },
  'darwin-arm64': {
    archive: 'bun-darwin-aarch64.zip',
    archiveSha256: 'c669e97f6164e1c96e0701748db98dfa77492908cbd8394c7557134a735de381',
    binary: 'bun-darwin-aarch64/bun',
    binarySha256: '539598c775882420b9d8deb7dc14d845f20f7d26f5600c50ab067dde6ac3f3bf',
  },
  'linux-arm64': {
    archive: 'bun-linux-aarch64.zip',
    archiveSha256: '4b1a332ee861983eb93bcfe6f770fff94e3e31b2c388bdaea3c8ed35e58eed0e',
    binary: 'bun-linux-aarch64/bun',
    binarySha256: '086c4121c8738a8e0f5ed730e8a461bc3973b4444e372ddb77aef9a747fa2ae9',
  },
};

const rootDir = path.resolve(__dirname, '..');
const destination = path.join(rootDir, 'dist-native', process.platform === 'win32' ? 'bun.exe' : 'bun');
const platformKey = `${process.platform}-${process.arch}`;
const platform = PLATFORMS[platformKey];

async function versionOf(binary) {
  return new Promise((resolve) => {
    const child = spawn(binary, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.once('error', () => resolve(null));
    child.once('exit', (code) => resolve(code === 0 ? output.trim() : null));
  });
}

async function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let position = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

async function download(url, destinationPath) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`Bun download failed with HTTP ${response.status}.`);
  }
  const handle = await fs.open(destinationPath, 'w', 0o600);
  try {
    for await (const chunk of response.body) {
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
}

async function verifyPublisherChecksumManifest(signaturePath, temporaryDir, archiveName) {
  const home = path.join(temporaryDir, 'gnupg-home');
  const verifiedManifest = path.join(temporaryDir, 'SHASUMS256.verified.txt');
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const gpgExecutable = process.env.GPG_EXECUTABLE || 'gpg';
  const gpgPath = (value) => {
    if (process.platform !== 'win32') return value;
    // The Windows runner's Git-for-Windows GnuPG uses MSYS paths. Convert
    // every filesystem argument explicitly; passing C:\... makes MSYS GPG
    // treat it as a relative path under the current D: checkout directory.
    const converter = process.env.GPG_PATH_CONVERTER || 'cygpath';
    const converted = spawnSync(converter, ['-u', value], { encoding: 'utf8', windowsHide: true });
    if (converted.error || converted.status !== 0 || !converted.stdout.trim()) {
      throw new Error(`Unable to convert a Windows path for GnuPG (${converted.error?.message || converted.stderr || converted.status}).`);
    }
    return converted.stdout.trim();
  };
  const gpgHome = gpgPath(home);
  const runGpg = (args) => {
    const result = spawnSync(gpgExecutable, ['--homedir', gpgHome, '--batch', '--status-fd', '1', ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (result.error) {
      throw new Error(`Publisher signature verification requires gpg (${result.error.message}).`);
    }
    if (result.status !== 0) {
      throw new Error(`Bun publisher signature verification failed: ${(result.stderr || result.stdout || '').trim()}`);
    }
    return result;
  };

  runGpg(['--import', gpgPath(RELEASE_KEY)]);
  // The signer fingerprint is pinned independently of the downloaded key.
  // Use the portable machine-readable VALIDSIG status rather than
  // `--assert-signer`, which is unavailable in GnuPG 2.2 on Ubuntu runners.
  // `--decrypt --output` verifies a clear-signed manifest and extracts its body.
  const verification = runGpg([
    '--decrypt', '--output', gpgPath(verifiedManifest), gpgPath(signaturePath),
  ]);
  const validSignature = verification.stdout.split(/\r?\n/)
    .find((line) => line.startsWith('[GNUPG:] VALIDSIG '));
  const signerFields = validSignature?.split(/\s+/).slice(2) || [];
  const signingFingerprint = signerFields[0]?.toUpperCase();
  const primaryFingerprint = signerFields.at(-1)?.toUpperCase();
  if (signingFingerprint !== RELEASE_SIGNER && primaryFingerprint !== RELEASE_SIGNER) {
    throw new Error(`Bun checksum manifest was not signed by the pinned Oven/Bun release key ${RELEASE_SIGNER}.`);
  }
  const manifest = await fs.readFile(verifiedManifest, 'utf8');
  const digests = new Map();
  for (const entry of manifest.split(/\r?\n/)) {
    const match = entry.match(/^([a-f0-9]{64})\s+[* ]?(.+)$/i);
    if (!match) continue;
    const name = match[2];
    const digest = match[1].toLowerCase();
    if (digests.has(name) && digests.get(name) !== digest) {
      throw new Error(`Signed Bun checksum manifest contains conflicting entries for ${name}.`);
    }
    digests.set(name, digest);
  }
  // Every platform pin is checked against the same authenticated manifest on
  // every runner, not merely the archive selected by that runner. This makes
  // a stale or mistyped cross-platform pin fail before any package is built.
  for (const [target, candidate] of Object.entries(PLATFORMS)) {
    const digest = digests.get(candidate.archive);
    if (!digest) throw new Error(`Signed Bun checksum manifest does not contain ${candidate.archive} (${target}).`);
    if (digest !== candidate.archiveSha256) {
      throw new Error(`Pinned Bun archive SHA-256 does not match the publisher-signed manifest for ${candidate.archive} (${target}).`);
    }
  }
  const selected = digests.get(archiveName);
  if (!selected) throw new Error(`Signed Bun checksum manifest does not contain ${archiveName}.`);
  return selected;
}

async function extractBinary(archivePath, archiveBinaryPath, destinationPath) {
  if (process.platform === 'win32') {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gajae-bun-extract-'));
    try {
      // The Node process runs under Git Bash in CI. Its PATH resolves
      // `tar.exe` to Git-for-Windows/MSYS tar, which interprets native drive
      // paths such as C:\\... as remote `host:path` archive syntax. Use the
      // inbox Windows PowerShell ZIP implementation so archive and output
      // paths stay native Windows paths all the way through extraction.
      const scriptPath = path.join(directory, 'extract-archive.ps1');
      await fs.writeFile(scriptPath, [
        'param([Parameter(Mandatory=$true)][string]$ArchivePath, [Parameter(Mandatory=$true)][string]$DestinationPath)',
        '$ErrorActionPreference = "Stop"',
        'Expand-Archive -LiteralPath $ArchivePath -DestinationPath $DestinationPath -Force',
        '',
      ].join('\n'), { mode: 0o600 });
      const powershell = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
      );
      await new Promise((resolve, reject) => {
        const child = spawn(powershell, [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', scriptPath, archivePath, directory,
        ], { stdio: 'inherit', windowsHide: true });
        child.once('error', reject);
        child.once('close', code => code === 0
          ? resolve()
          : reject(new Error(`PowerShell ZIP extraction failed: ${code}`)));
      });
      await fs.copyFile(path.join(directory, archiveBinaryPath), destinationPath);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
    return;
  }
  const output = createWriteStream(destinationPath, { mode: 0o700 });
  const child = spawn('unzip', ['-p', archivePath, archiveBinaryPath], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`unzip could not extract the Bun binary (exit code ${code}).`));
    });
  });
  await Promise.all([pipeline(child.stdout, output), exited]);
}

if (!platform) {
  throw new Error(`Bun ${BUN_VERSION} is not bundled for ${platformKey}; supported: ${Object.keys(PLATFORMS).join(', ')}.`);
}

const installedDigest = await fs.access(destination).then(() => sha256(destination), () => null);
await fs.mkdir(path.dirname(destination), { recursive: true });
const temporaryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gajae-bun-'));
const archivePath = path.join(temporaryDir, platform.archive);
const signaturePath = path.join(temporaryDir, 'SHASUMS256.txt.asc');
const temporaryBinary = path.join(path.dirname(destination), `.bun-${process.pid}${process.platform === 'win32' ? '.exe' : '.tmp'}`);

try {
  console.log(`Downloading Bun ${BUN_VERSION} for ${platformKey}...`);
  await download(`${RELEASE_BASE_URL}/SHASUMS256.txt.asc`, signaturePath);
  const publisherDigest = await verifyPublisherChecksumManifest(signaturePath, temporaryDir, platform.archive);
  if (publisherDigest !== platform.archiveSha256) {
    throw new Error(`Pinned Bun archive SHA-256 does not match the publisher-signed manifest for ${platform.archive}.`);
  }
  if (installedDigest === platform.binarySha256) {
    console.log(`Publisher signature and archive pin verified; Bun ${BUN_VERSION} is already available at dist-native/${path.basename(destination)}.`);
  } else {
    if (installedDigest !== null) {
      console.log(`Replacing dist-native/${path.basename(destination)}: its SHA-256 is ${installedDigest}, not the pinned ${platform.binarySha256}.`);
    }
    await download(`${RELEASE_BASE_URL}/${platform.archive}`, archivePath);
    const digest = await sha256(archivePath);
    if (digest !== publisherDigest || digest !== platform.archiveSha256) {
      throw new Error('Downloaded Bun archive failed publisher-signed SHA-256 verification.');
    }

    await extractBinary(archivePath, platform.binary, temporaryBinary);
    if (process.platform !== 'win32') await fs.chmod(temporaryBinary, 0o755);
    if (await sha256(temporaryBinary) !== platform.binarySha256) {
      throw new Error('Extracted Bun binary does not match its secondary SHA-256 pin.');
    }
    if (await versionOf(temporaryBinary) !== BUN_VERSION) {
      throw new Error('Extracted Bun binary did not report the requested version.');
    }
    await fs.rm(destination, { force: true });
    await fs.rename(temporaryBinary, destination);
    console.log(`Installed Bun ${BUN_VERSION} at dist-native/${path.basename(destination)}.`);
  }
} finally {
  await fs.rm(temporaryBinary, { force: true });
  await fs.rm(temporaryDir, { recursive: true, force: true });
}
