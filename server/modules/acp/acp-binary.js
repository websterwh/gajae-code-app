import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, stat, chmod, rename, readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAX_DOWNLOAD = 512 * 1024 * 1024;

// Use Python's standard-library ZIP/TAR readers, but never extractall.
// Reject symlinks, hardlinks, devices, absolute paths and traversal.
// Bound inflated data before writing any member.
const EXTRACT = String.raw`
import os, pathlib, shutil, stat, sys, tarfile, zipfile
archive, dest, kind = sys.argv[1:]
root = pathlib.Path(dest)
total = 0
count = 0
def target(name, size):
    global total, count
    count += 1
    total += size
    if count > 20000 or total > 1024**3:
        raise ValueError("archive exceeds extraction limits")
    p = pathlib.PurePosixPath(name)
    if p.is_absolute() or ".." in p.parts or "\\" in name or ":" in name:
        raise ValueError("unsafe archive member")
    return root.joinpath(*p.parts)
def write(p, source, mode):
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("xb") as out:
        shutil.copyfileobj(source, out)
    p.chmod(0o700 if mode & 0o111 else 0o600)
if kind == "zip":
    with zipfile.ZipFile(archive) as z:
        for m in z.infolist():
            mode = m.external_attr >> 16
            p = target(m.filename, m.file_size)
            if m.is_dir():
                p.mkdir(parents=True, exist_ok=True)
            elif stat.S_IFMT(mode) not in (0, stat.S_IFREG):
                raise ValueError("unsupported ZIP member")
            else:
                with z.open(m) as src:
                    write(p, src, mode)
elif kind == "tar":
    with tarfile.open(archive, "r:*") as t:
        for m in t:
            p = target(m.name, m.size)
            if m.isdir():
                p.mkdir(parents=True, exist_ok=True)
            elif m.isfile():
                with t.extractfile(m) as src:
                    write(p, src, m.mode)
            else:
                raise ValueError("unsupported TAR member")
else:
    raise ValueError("unsupported archive")
`;

export function binaryChoice(distribution, platform = process.platform, arch = process.arch) {
  const os = { linux: 'linux', darwin: 'darwin', win32: 'windows' }[platform];
  const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch];
  if (!os || !cpu) return null;
  const entry = distribution?.[os + '-' + cpu];
  if (!entry || typeof entry.archive !== 'string' || !/^https:\/\//i.test(entry.archive)
    || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256)
    || typeof entry.cmd !== 'string' || !entry.cmd || path.isAbsolute(entry.cmd)
    || entry.cmd.split(/[\\/]/).includes('..') || entry.cmd.includes('\\') || entry.cmd.includes(':')
    || (entry.env && Object.keys(entry.env).length)
    || (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== 'string')))) return null;
  const pathname = new URL(entry.archive).pathname.toLowerCase();
  const archiveType = pathname.endsWith('.zip') ? 'zip' : /\.(tar\.gz|tgz|tar\.bz2|tbz2|tar)$/.test(pathname) ? 'tar' : null;
  if (!archiveType) return null;
  return { kind: 'binary', package: entry.archive, args: entry.args ?? [], sha256: entry.sha256.toLowerCase(), cmd: entry.cmd, archiveType };
}

function extract(archive, directory, type) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-I', '-c', EXTRACT, archive, directory, type], { shell: false, stdio: 'ignore' });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(); else reject(new Error('ACP archive extraction failed'));
    });
  });
}

export async function installBinary(entry, choice, directory, fetcher = fetch) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(path.join(directory, '.install-'));
  const archive = path.join(staging, 'archive');
  const unpacked = path.join(staging, 'files');
  try {
    // Registry metadata supplies the URL and checksum; never accept browser URLs.
    const response = await fetcher(choice.package, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok || !response.body || (response.url && !response.url.startsWith('https://'))) throw new Error('ACP archive unavailable');
    const hash = createHash('sha256');
    let size = 0;
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length;
        if (size > MAX_DOWNLOAD) return callback(new Error('ACP archive too large'));
        hash.update(chunk);
        callback(null, chunk);
      },
    }), createWriteStream(archive, { mode: 0o600, flags: 'wx' }));
    if (hash.digest('hex') !== choice.sha256) throw new Error('ACP archive checksum mismatch');
    await mkdir(unpacked, { mode: 0o700 });
    await extract(archive, unpacked, choice.archiveType);
    const canonicalRoot = await realpath(unpacked);
    const executable = await realpath(path.resolve(canonicalRoot, choice.cmd));
    const relative = path.relative(canonicalRoot, executable);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !(await stat(executable)).isFile()) throw new Error('Invalid ACP executable');
    await chmod(executable, 0o700);
    const destination = path.join(directory, entry.id + '-' + randomUUID());
    await rename(unpacked, destination);
    return { id: entry.id, name: entry.name, version: entry.version, source: 'registry', command: path.join(destination, relative), args: choice.args };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}


/** Only UUID installation directories owned by this manager are removable. */
export async function pruneManagedBinaries(directory, commands) {
  let root;
  try { root = await realpath(directory); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const retained = new Set();
  for (const command of commands) {
    let canonical;
    try { canonical = await realpath(command); } catch { continue; }
    const relative = path.relative(root, canonical);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    retained.add(relative.split(path.sep)[0]);
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || retained.has(entry.name) || !/^[\w.-]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.name)) continue;
    await rm(path.join(root, entry.name), { recursive: true, force: true });
  }
}
