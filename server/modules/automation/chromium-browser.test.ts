import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChromiumBrowser } from './chromium-browser.js';

test('interactive Chromium isolates session tabs, shares durable profile state and accepts input', { timeout: 150_000 }, async t => {
  const old = { enabled: process.env.GJC_WEB_CHROMIUM, profile: process.env.GJC_CHROMIUM_PROFILE, sandbox: process.env.GJC_CHROMIUM_NO_SANDBOX };
  const profile = await mkdtemp(path.join(tmpdir(), 'gjc-chromium-'));
  const browser = new ChromiumBrowser();
  const restarted = new ChromiumBrowser();
  const hints: string[] = [];
  const site = http.createServer((req, res) => {
    hints.push(String(req.headers['sec-ch-ua'] ?? ''));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Browser fixture</title><input id="field"><p id="identity"></p><button style="position:fixed;right:0;bottom:0" onclick="document.getElementById(\'result\').textContent=\'edge clicked\'">Edge</button><button id="button" onclick="document.getElementById(\'result\').textContent=document.getElementById(\'field\').value">Save</button><p id="result"></p><p id="stored"></p><script>document.getElementById(\'identity\').textContent=JSON.stringify({webdriver:navigator.webdriver,ua:navigator.userAgent});if(location.search==="?set=1"){localStorage.setItem("shared","persisted");document.cookie="test=persisted; Max-Age=3600; Path=/"}document.getElementById("stored").textContent=(localStorage.getItem("shared")||"missing")+" "+document.cookie;</script>');
  });
  try {
    process.env.GJC_WEB_CHROMIUM = '1';
    process.env.GJC_CHROMIUM_PROFILE = profile;
    // This fixture visits only a local, controlled page on an isolated CI runner.
    process.env.GJC_CHROMIUM_NO_SANDBOX = '1';
    if (!browser.available() || process.getuid?.() === 0) { t.skip('Chromium is unavailable or runner is root'); return; }
    site.listen(0, '127.0.0.1');
    await once(site, 'listening');
    const address = site.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port + '/';
    async function waitForText(instance: ChromiumBrowser, id: string, needle: string) {
      for (let i = 0; i < 30; i++) {
        try {
          const state = await instance.state(id);
          if (state.binding && state.tabs[0]?.url.startsWith(base)) {
            const observed = await instance.command(id, { action: 'observe' }, state.binding) as { text: string };
            if (observed.text.includes(needle)) return state;
          }
        } catch { /* navigation is still settling */ }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      throw new Error('Browser fixture did not render: ' + needle);
    }
    await browser.open('one', { url: base + '?set=1' });
    const first = await waitForText(browser, 'one', 'persisted test=persisted');
    await browser.open('two', { url: base + '?read=1' });
    const second = await waitForText(browser, 'two', 'persisted test=persisted');
    assert.notEqual(first.activeTabId, second.activeTabId);
    assert.notEqual(first.binding?.windowEpoch, second.binding?.windowEpoch);
    assert.ok(first.binding && second.binding);
    await assert.rejects(browser.command('two', { action: 'reload' }, first.binding), /document_changed/);
    await browser.command('two', { action: 'fill', selector: '#field', text: 'hello browser' }, second.binding);
    await browser.command('two', { action: 'click', selector: '#button' }, second.binding);
    await waitForText(browser, 'two', 'hello browser');
    const controller = new AbortController();
    try {
      let received: Parameters<Parameters<ChromiumBrowser['streamFrames']>[2]['frame']>[0] | undefined;
      await browser.streamFrames('two', { width: 640, height: 480 }, {
        frame: value => { received = value; },
        end: () => {},
      }, controller.signal);
      for (let i = 0; i < 50 && !received; i++) await new Promise(resolve => setTimeout(resolve, 100));
      assert.ok(received, 'Chromium pushes a live frame without a screenshot request');
      assert.equal(received.width, 640);
      assert.equal(received.height, 480);
      assert.equal(received.state.sessionId, 'two');
      assert.ok(received.image.length > 100);
    } finally { controller.abort(); }
    await browser.frame('two', { width: 1280, height: 800 });
    const pendingFrame = browser.frame('two');
    assert.equal(browser.frame('two'), pendingFrame, 'concurrent observers share one screenshot capture');
    const frame = await pendingFrame;
    assert.equal(frame.width, 1280);
    assert.ok(typeof frame.image === 'string' && frame.image.length > 100);
    const identity = await browser.command('two', { action: 'extract', selector: '#identity' }, (await browser.state('two')).binding!) as { text: string };
    assert.equal(JSON.parse(identity.text).webdriver, false);
    assert.doesNotMatch(JSON.parse(identity.text).ua, /HeadlessChrome/);
    assert.ok(hints.every(value => !value.includes('HeadlessChrome')));
    assert.ok(hints.some(value => value.includes('Chromium') || value.includes('Google Chrome')), 'native client hints are retained');
    const narrow = await browser.frame('two', { width: 390, height: 640 });
    assert.equal(narrow.width, 390);
    assert.equal(narrow.height, 640);
    const image = Buffer.from(String(narrow.image), 'base64');
    // JPEG SOF dimensions prove Chromium actually rendered the requested size.
    let dimensions: number[] = [];
    for (let i = 2; i < image.length - 9; i++) {
      if (image[i] === 0xff && [0xc0, 0xc1, 0xc2].includes(image[i + 1])) { dimensions = [image.readUInt16BE(i + 7), image.readUInt16BE(i + 5)]; break; }
    }
    assert.deepEqual(dimensions, [390, 640]);
    await browser.input('two', { kind: 'click', x: 380, y: 630, viewport: { width: 390, height: 640 } }, narrow.state.binding!);
    await waitForText(browser, 'two', 'edge clicked');
    assert.equal((await browser.frame('one')).width, 1280, 'session viewport is isolated');
    await browser.frame('two', { width: 800, height: 450 });
    await assert.rejects(browser.input('two', { kind: 'click', x: 380, y: 630, viewport: { width: 390, height: 640 } }, narrow.state.binding!), /viewport_changed/);
    for (const size of [{ width: NaN, height: 640 }, { width: 0, height: 640 }, { width: 4096, height: 4096 }]) await assert.rejects(browser.frame('two', size), /invalid_browser_viewport/);
    assert.equal((await browser.close('one')).closed, true);
    assert.equal((await browser.state('one')).tabs.length, 0);
    await browser.shutdown();
    await restarted.open('three', { url: base + '?read=2' });
    await waitForText(restarted, 'three', 'persisted test=persisted');
  } finally {
    await browser.shutdown();
    await restarted.shutdown();
    if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()));
    await rm(profile, { recursive: true, force: true });
    for (const [key, value] of Object.entries({ GJC_WEB_CHROMIUM: old.enabled, GJC_CHROMIUM_PROFILE: old.profile, GJC_CHROMIUM_NO_SANDBOX: old.sandbox })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
