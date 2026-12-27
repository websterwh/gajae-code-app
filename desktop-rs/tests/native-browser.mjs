// Opt-in macOS smoke test. Run from the repo root with the desktop app closed.
// No identity provider, remote-control grants or external websites required.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';

assert.equal(process.platform, 'darwin');
const source = `
import { createRoot } from 'react-dom/client';
import Browser from './src/components/main-content/view/InteractiveBrowser';
const page = 'http://localhost:' + location.port;
const report = message => fetch('/log/' + encodeURIComponent(message));
const wait = () => new Promise(resolve => setTimeout(resolve, 1000));
const click = label => document.querySelector('[aria-label="' + label + '"]').click();
window.addEventListener('gajae-native-browser-state', ({ detail }) => {
  if (detail.kind === 'loaded') report('loaded ' + new URL(detail.url).pathname);
});
createRoot(document.querySelector('main')).render(
  <Browser sessionId="test" initialUrl={page + '/one'} onClose={() => report('closed')} />
);
(async () => {
  for (let i = 0; i < 10 && document.querySelectorAll('[role=tab]').length !== 2; i++) await wait();
  report('tabs ' + document.querySelectorAll('[role=tab]').length);
  document.querySelector('[role=tab]').click();
  await wait();
  const field = document.querySelector('input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, page + '/two');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await wait();
  click('Go');
  await wait();
  click('Back');
  await wait();
  click('Forward');
  await wait();
  document.querySelector('main').style.width = '410px';
  await wait();
  document.querySelectorAll('[aria-label="Close tab"]')[1].click();
  await wait();
  report('remaining ' + document.querySelectorAll('[role=tab]').length);
  if (document.querySelector('main').hasAttribute('data-notifications')) setTimeout(() => fetch('/logout'), 48000);
})();
`;
const bundle = await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, jsx: 'automatic', write: false,
});
const events = [];
const notifications = process.argv.includes('--notifications');
const cookie = 'gajae_oidc_session=' + randomBytes(32).toString('base64url');
const server = createServer((req, res) => {
  if (req.url.startsWith('/log/')) events.push(decodeURIComponent(req.url.slice(5)));
  if (req.url === '/app.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(bundle.outputFiles[0].contents);
  }
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/api/auth/oidc/start?returnTo=%2F') {
    events.push('oidc start');
    res.writeHead(302, { Location: `http://localhost:${server.address().port}/authorize` });
    return res.end();
  }
  if (req.url === '/authorize') {
    return res.end(`<script>
      if (!window.__GAJAE_NATIVE_BROWSER_TOKEN__ && !window.__GAJAE_REMOTE_NATIVE__) {
        location.replace('http://127.0.0.1:${server.address().port}/api/auth/oidc/callback');
      }
    </script>`);
  }
  if (req.url === '/api/auth/oidc/callback') {
    events.push('oidc callback');
    res.writeHead(302, { Location: '/', 'Set-Cookie': cookie + '; Path=/; HttpOnly' });
    return res.end();
  }
  if (notifications && req.url === '/logout') {
    res.setHeader('Set-Cookie', 'gajae_oidc_session=; Path=/; HttpOnly; Max-Age=0');
    events.push('logout');
    return res.end();
  }
  if (req.url === '/') {
    if (!notifications && req.headers.cookie !== cookie) {
      res.writeHead(302, { Location: '/api/auth/oidc/start?returnTo=%2F' });
      return res.end();
    }
    if (notifications) res.setHeader('Set-Cookie', cookie + '; Path=/; HttpOnly');
    return res.end('<style>section>div:last-child{height:340px}form{display:inline}</style><main ' + (notifications ? 'data-notifications' : '') + '></main><script src="/app.js"></script>');
  }
  if (req.url !== '/one' && req.url !== '/two') return res.end();
  res.end(`<script>
    const report = s => fetch('/log/' + encodeURIComponent(s));
    report('token ' + !!window.__GAJAE_NATIVE_BROWSER_TOKEN__);
    onresize = () => report('width ' + innerWidth);
    onpageshow = () => report('shown ' + location.pathname);
    if (location.pathname === '/one') {
      window.open('/popup', '_blank');
      window.__TAURI_INTERNALS__.invoke('get_settings')
        .then(() => report('IPC allowed'), () => report('IPC denied'));
    }
  </script>`);
});
if (notifications) {
  // Keep a browser child alive through notification registration and logout.
  const channel = new WebSocketServer({ server, path: '/desktop-notifications' });
  channel.on('connection', (socket, request) => {
    socket.on('message', bytes => {
      const frame = JSON.parse(bytes.toString());
      if (request.headers.cookie === cookie && frame.type === 'register' && frame.platform === 'macos') {
        events.push('registered');
      }
    });
    socket.on('close', () => events.push('disconnected'));
  });
}
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const settings = join(homedir(), 'Library/Application Support/app.gajae.remote-desktop/settings.json');
const data = JSON.stringify({ serverUrl: 'http://127.0.0.1:' + server.address().port + '/' });
let created = false;
let child;
try {
  await mkdir(dirname(settings), { recursive: true });
  await writeFile(settings, data, { flag: 'wx', mode: 0o600 });
  created = true;
  child = spawn('desktop-rs/src-tauri/target/debug/gajae-remote-desktop', [], { stdio: 'inherit' });
  await once(child, 'spawn');
  for (let i = 0; i < 100 && child.exitCode === null && !events.includes('remaining 1'); i++) await delay(250);
  if (notifications) {
    for (let i = 0; i < 90 && child.exitCode === null && !events.includes('disconnected'); i++) await delay(1000);
    assert.deepEqual(events.filter(s => ['registered', 'logout', 'disconnected'].includes(s)),
      ['registered', 'logout', 'disconnected']);
  }
  console.log(events);
  if (!notifications) {
    assert.deepEqual(events.filter(s => s.startsWith('oidc ')), ['oidc start', 'oidc callback']);
  }
  for (const event of ['tabs 2', 'loaded /popup', 'token false', 'IPC denied', 'width 410', 'remaining 1']) {
    assert.ok(events.includes(event), event);
  }
  assert.ok(!events.includes('token true') && !events.includes('IPC allowed'));
  assert.deepEqual(events.filter(s => s.startsWith('shown ')), ['shown /one', 'shown /two', 'shown /one', 'shown /two']);
} finally {
  server.close();
  if (child?.pid && child.exitCode === null && !child.signalCode) {
    child.kill();
    await once(child, 'exit');
  }
  if (created && await readFile(settings, 'utf8') === data) await unlink(settings);
}
