import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChromiumBrowser } from './chromium-browser.js';

test('startup pipe failures report sandbox diagnostics and reap the failed child', async t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) { t.skip('fixture requires a non-root POSIX runner'); return; }
  const root = await mkdtemp(path.join(tmpdir(), 'chromium-startup-'));
  const binary = path.join(root, 'fixture');
  const pidFile = path.join(root, 'pid');
  const old = { binary: process.env.GJC_CHROMIUM_PATH, profile: process.env.GJC_CHROMIUM_PROFILE };
  const browser = new ChromiumBrowser();
  try {
    // Leave the child alive after closing its CDP pipe: failure must reap it,
    // otherwise a real Chromium keeps the persistent profile locked on retry.
    await writeFile(binary, '#!' + process.execPath + '\n' + `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));process.stderr.write('No usable sandbox! Failed to move to new namespace: Operation not permitted\\n',()=>{fs.closeSync(3);fs.closeSync(4);});setInterval(()=>{},1000);`, { mode: 0o700 });
    process.env.GJC_CHROMIUM_PATH = binary;
    process.env.GJC_CHROMIUM_PROFILE = path.join(root, 'profile');
    await assert.rejects(browser.open('qa', {}), /sandbox initialization failed.*sandboxing has not been disabled/);
    const pid = Number(await readFile(pidFile, 'utf8'));
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
    assert.equal((await browser.state('qa')).activeTabId, null);
    // The same instance can attempt a fresh launch, without stale child state.
    await writeFile(binary, '#!' + process.execPath + '\nprocess.stderr.write("ProcessSingleton: user data directory is already in use\\n");process.exit(1);', { mode: 0o700 });
    await assert.rejects(browser.open('qa', {}), /profile is already in use/);
    await writeFile(binary, '#!' + process.execPath + '\nprocess.stderr.write("ERROR:chrome/browser/process_singleton_posix.cc:367 The profile appears to be in use by another Chromium process (9641) on another computer (old-container).\\n");process.exit(1);', { mode: 0o700 });
    await assert.rejects(browser.open('qa', {}), /locked by a previous container.*confirming no other browser or container/);
  } finally {
    await browser.shutdown();
    if (old.binary === undefined) delete process.env.GJC_CHROMIUM_PATH; else process.env.GJC_CHROMIUM_PATH = old.binary;
    if (old.profile === undefined) delete process.env.GJC_CHROMIUM_PROFILE; else process.env.GJC_CHROMIUM_PROFILE = old.profile;
    await rm(root, { recursive: true, force: true });
  }
});

test('graceful shutdown waits for profile flush after the CDP pipe closes', async t => {
  if (process.platform === 'win32' || process.getuid?.() === 0) { t.skip('fixture requires a non-root POSIX runner'); return; }
  const root = await mkdtemp(path.join(tmpdir(), 'chromium-shutdown-'));
  const binary = path.join(root, 'fixture');
  const flushed = path.join(root, 'flushed');
  const pidFile = path.join(root, 'pid');
  const old = { binary: process.env.GJC_CHROMIUM_PATH, profile: process.env.GJC_CHROMIUM_PROFILE };
  const browser = new ChromiumBrowser();
  try {
    // The browser closes its DevTools transport before completing profile I/O.
    // Killing it on EOF loses that write, even though Browser.close succeeded.
    await writeFile(binary, '#!' + process.execPath + '\n' + `
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const input = new (require('node:net').Socket)({fd: 3, readable: true, writable: false});
let pending = '';
input.on('data', chunk => {
  pending += chunk.toString();
  let end;
  while ((end = pending.indexOf('\\0')) >= 0) {
    const message = JSON.parse(pending.slice(0, end));
    pending = pending.slice(end + 1);
    const result = ({'Browser.getVersion': {userAgent: 'Chrome/1'}, 'Target.createTarget': {targetId: 'target'}, 'Target.attachToTarget': {sessionId: 'session'}, 'Runtime.evaluate': {result: {value: {metadata: {}}}}, 'Page.getFrameTree': {frameTree: {frame: {id: 'root', url: 'about:blank'}}}, 'Page.getNavigationHistory': {entries: [{title: ''}], currentIndex: 0}})[message.method] || {};
    fs.writeSync(4, JSON.stringify({id: message.id, result}) + '\\0');
    if (message.method === 'Browser.close') {
      input.destroy();
      fs.closeSync(4);
      setTimeout(() => { fs.writeFileSync(${JSON.stringify(flushed)}, 'persisted'); process.exit(0); }, 250);
    }
  }
});
`, { mode: 0o700 });
    process.env.GJC_CHROMIUM_PATH = binary;
    process.env.GJC_CHROMIUM_PROFILE = path.join(root, 'profile');
    await browser.open('qa', {});
    const shutdownStarted = performance.now();
    await browser.shutdown();
    assert.ok(performance.now() - shutdownStarted < 15_000, 'child exited within the graceful shutdown period');
    assert.equal(await readFile(flushed, 'utf8'), 'persisted');
    const pid = Number(await readFile(pidFile, 'utf8'));
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  } finally {
    await browser.shutdown();
    if (old.binary === undefined) delete process.env.GJC_CHROMIUM_PATH; else process.env.GJC_CHROMIUM_PATH = old.binary;
    if (old.profile === undefined) delete process.env.GJC_CHROMIUM_PROFILE; else process.env.GJC_CHROMIUM_PROFILE = old.profile;
    await rm(root, { recursive: true, force: true });
  }
});
