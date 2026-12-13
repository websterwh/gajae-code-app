import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { fileURLToPath, pathToFileURL } from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url));
const html = (await readFile(path.join(directory, 'index.html'), 'utf8'))
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, '')
  .replace(/<script\b[^>]*\/>/giu, '');

test('native remote-control settings are prominent, functional and hidden in standalone mode', async () => {
  const dom = new Window({ url: 'http://tauri.localhost/' });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  dom.document.write(html);

  let settings = {
    localMode: false,
    serverUrl: 'https://gjc.gleggers.com',
    remoteControlEnabled: false,
    sharedDirectories: [],
  };
  const calls = [];
  dom.__TAURI__ = {
    core: {
      invoke: async (name, args = {}) => {
        calls.push({ name, args });
        if (name === 'get_settings') return structuredClone(settings);
        if (name === 'connect_server') return { ...settings };
        if (name === 'toggle_remote_control') {
          settings = { ...settings, remoteControlEnabled: args.enabled === true };
          return { settings: structuredClone(settings) };
        }
        throw new Error(`Unexpected native settings command: ${name}`);
      },
    },
  };
  globalThis.window = dom;
  globalThis.document = dom.document;

  try {
    await import(`${pathToFileURL(path.join(directory, 'settings.js')).href}?native-settings-test`);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const remote = dom.document.querySelector('#remote-control-section');
    const folders = dom.document.querySelector('#shared-folder-section');
    assert.equal(remote.hidden, false, 'authenticated remote settings show remote control');
    assert.equal(folders.hidden, false, 'remote mode exposes explicitly granted shared folders');
    assert.ok(remote.compareDocumentPosition(folders) & dom.Node.DOCUMENT_POSITION_FOLLOWING,
      'remote control is presented before shared-folder configuration');
    assert.equal(remote.querySelector('label span')?.textContent, 'Enable This Device for Remote Control');

    const toggle = dom.document.querySelector('#remote');
    toggle.checked = true;
    toggle.dispatchEvent(new dom.Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(calls.slice(-2).map((call) => call.name), ['connect_server', 'toggle_remote_control']);
    assert.equal(calls.at(-1).args.enabled, true);
    assert.equal(toggle.checked, true);
    assert.equal(dom.document.querySelector('#status')?.textContent, 'This computer is enabled for remote control.');

    settings = { ...settings, localMode: true };
    dom.dispatchEvent(new dom.Event('gajae-settings-shown'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(remote.hidden, true, 'standalone mode hides remote enrollment');
    assert.equal(folders.hidden, true, 'standalone mode hides remote shared folders');
  } finally {
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    await dom.happyDOM.abort();
  }
});
