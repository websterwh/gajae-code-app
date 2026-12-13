// Stage an offline, host-native server payload from an already built checkout.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const target = path.join(root, 'desktop-rs/src-tauri/server-payload');
const temporary = `${target}.staging`;
await fs.rm(temporary, { recursive: true, force: true });
await fs.mkdir(temporary, { recursive: true });
try {
  for (const name of ['dist', 'dist-server', 'dist-native', 'node_modules', 'public', 'package.json', 'shared']) {
    await fs.cp(path.join(root, name), path.join(temporary, name), { recursive: true, dereference: true });
  }
  await fs.mkdir(path.join(temporary, 'server'));
  await fs.copyFile(path.join(root, 'server/gjc-runtime-manifest.json'), path.join(temporary, 'server/gjc-runtime-manifest.json'));
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  await fs.copyFile(process.execPath, path.join(temporary, nodeName));
  const bunName = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const coreName = process.platform === 'win32' ? 'gajae-core.exe' : 'gajae-core';
  for (const executable of [nodeName, path.join('dist-native', bunName), path.join('dist-native', coreName)]) {
    const executablePath = path.join(temporary, executable);
    const stat = await fs.stat(executablePath).catch(() => null);
    if (!stat?.isFile() || stat.size < 1024 * 1024) {
      throw new Error(`Cannot stage a complete standalone runtime: ${executable} is missing or truncated.`);
    }
    if (process.platform !== 'win32') await fs.chmod(executablePath, 0o755);
  }
  await fs.rm(target, { recursive: true, force: true });
  await fs.rename(temporary, target);
  console.log(`Staged local runtime at ${target}`);
} finally { await fs.rm(temporary, { recursive: true, force: true }); }
