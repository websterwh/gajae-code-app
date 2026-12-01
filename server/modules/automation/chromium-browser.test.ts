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
  const site = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Browser fixture</title><input id="field"><button id="button" onclick="document.getElementById(\'result\').textContent=document.getElementById(\'field\').value">Save</button><p id="result"></p><p id="stored"></p><script>if(location.search==="?set=1"){localStorage.setItem("shared","persisted");document.cookie="test=persisted; Max-Age=3600; Path=/"}document.getElementById("stored").textContent=(localStorage.getItem("shared")||"missing")+" "+document.cookie;</script>');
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
    const frame = await browser.frame('two');
    assert.equal(frame.width, 1280);
    assert.ok(typeof frame.image === 'string' && frame.image.length > 100);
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
