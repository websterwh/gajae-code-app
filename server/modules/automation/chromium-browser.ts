import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, chown, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

import { getDatabasePath } from '@/modules/database/index.js';

import type { BuiltinBrowserBinding, BuiltinBrowserCommand, BuiltinBrowserState } from '../../../shared/builtinBrowserProtocol.js';

import { automationOrigin, normalizeAutomationUrl } from './automation-url.js';

type Data = Record<string, unknown>;
type Reply = { id?: number; result?: Data; error?: { message?: string }; method?: string; sessionId?: string; params?: Data };
type Page = { target: string; cdp: string; epoch: string; document: number; root?: string; url: string; width: number; height: number; changedAt?: number };
type LiveFrame = { state: BuiltinBrowserState; image: string; width: number; height: number };
type FrameListener = { frame: (value: LiveFrame) => void; end: () => void };
type Cast = { page: Page; state: BuiltinBrowserState; listeners: Set<FrameListener>; refreshing: boolean; last?: LiveFrame };
const sameBinding = (a: BuiltinBrowserBinding | null, b: BuiltinBrowserBinding | null) =>
  a?.windowEpoch === b?.windowEpoch && a?.documentEpoch === b?.documentEpoch && a?.origin === b?.origin;
const WIDTH = 1280;
const HEIGHT = 800;
const MAX_PAGES = 16;
const MAX_FRAME = 12 * 1024 * 1024;

function executable(): string | undefined {
  return [process.env.GJC_CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'), process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe')]
    .find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));
}

function url(raw: string) {
  if (raw.length > 4096) throw new Error('invalid_url');
  const value = normalizeAutomationUrl(raw);
  if (value !== 'about:blank' && (new URL(value).username || new URL(value).password)) throw new Error('invalid_url');
  return value;
}
function binding(page: Page): BuiltinBrowserBinding {
  let origin: string | null = null;
  try { origin = automationOrigin(page.url); } catch { /* browser error and internal pages have no web origin */ }
  return { windowEpoch: page.epoch, documentEpoch: page.document, origin };
}
function check(page: Page, expected: BuiltinBrowserBinding) {
  const current = binding(page);
  if (current.windowEpoch !== expected.windowEpoch || current.documentEpoch !== expected.documentEpoch || current.origin !== expected.origin) throw new Error('browser_document_changed');
}

/** Private Chromium DevTools pipe (no listening TCP port). One browser profile,
 * one target per app session. Calls serialize so stale observations cannot
 * retarget input from another tab. Only mounted clients request screenshots. */
export class ChromiumBrowser {
  private child?: ChildProcess;
  private pipe?: Writable;
  private incoming = Buffer.alloc(0);
  private next = 0;
  private pending = new Map<number, { method: string; resolve: (value: Data) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private pages = new Map<string, Page>();
  private queue: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private stopping = false;
  private closingChild?: ChildProcess;
  private frameReads = new Map<string, Promise<{ state: BuiltinBrowserState; image: unknown; width: number; height: number }>>();
  private casts = new Map<string, Cast>();
  private userAgent = '';
  private identity?: Data;
  available(): boolean { return process.env.GJC_DESKTOP !== '1' && (process.env.GJC_WEB_CHROMIUM === '1' || Boolean(process.env.GJC_CHROMIUM_PATH)) && Boolean(executable()); }
  isOpen(id: string): boolean { return this.pages.has(id); }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    if (this.stopping || this.queued >= 32) return Promise.reject(new Error('browser_busy'));
    this.queued++;
    const result = this.queue.catch(() => {}).then(fn);
    this.queue = result.finally(() => { this.queued--; }).catch(() => {});
    return result;
  }
  private fail(child: ChildProcess, reason: Error) {
    if (this.child !== child) return;
    // A broken CDP pipe can leave Chromium alive holding the profile lock.
    // Reap that exact child before allowing another launch.
    // During Browser.close the DevTools transport can end before Chromium
    // finishes flushing its persistent profile. Shutdown owns that child's
    // termination and must let it exit normally within its grace period.
    if (this.closingChild !== child && child.exitCode === null && !child.killed) child.kill();
    this.child = undefined;
    this.pipe = undefined;
    this.incoming = Buffer.alloc(0);
    for (const id of this.casts.keys()) this.endCast(id);
    this.pages.clear();
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(reason); }
    this.pending.clear();
  }
  private read(child: ChildProcess, chunk: Buffer) {
    if (this.child !== child) return;
    this.incoming = Buffer.concat([this.incoming, chunk]);
    if (this.incoming.length > MAX_FRAME) { child.kill(); this.fail(child, new Error('browser_frame_too_large')); return; }
    let end: number;
    while ((end = this.incoming.indexOf(0)) >= 0) {
      const raw = this.incoming.subarray(0, end);
      this.incoming = this.incoming.subarray(end + 1);
      let reply: Reply;
      try { reply = JSON.parse(raw.toString('utf8')) as Reply; }
      catch { child.kill(); this.fail(child, new Error('browser_protocol_error')); return; }
      if (reply.id !== undefined) {
        const pending = this.pending.get(reply.id);
        if (!pending) continue;
        this.pending.delete(reply.id); clearTimeout(pending.timer);
        if (reply.error) pending.reject(new Error('Chromium '+ pending.method + ': ' + (reply.error.message ?? 'command failed')));
        else pending.resolve(reply.result ?? {});
      } else if (reply.method === 'Page.screencastFrame') {
        this.receiveCastFrame(reply);
      } else if (reply.method === 'Page.frameNavigated' || reply.method === 'Page.navigatedWithinDocument') {
        const page = [...this.pages.values()].find(item => item.cdp === reply.sessionId);
        if (!page) continue;
        const frame = reply.params?.frame as Data | undefined;
        if (frame && !frame.parentId) { page.root = String(frame.id); page.url = String(frame.url ?? 'about:blank'); page.document++; page.changedAt = Date.now() / 1000; }
        else if (reply.params?.frameId === page.root && typeof reply.params?.url === 'string') { page.url = reply.params.url; page.document++; page.changedAt = Date.now() / 1000; }
      } else if (reply.method === 'Target.detachedFromTarget' || reply.method === 'Target.targetDestroyed') {
        for (const [id, page] of this.pages) {
          if (page.cdp === reply.params?.sessionId || page.target === reply.params?.targetId) { this.endCast(id); this.pages.delete(id); }
        }
      }
    }
  }
  private endCast(id: string) {
    const cast = this.casts.get(id);
    if (!cast) return;
    this.casts.delete(id);
    for (const listener of cast.listeners) listener.end();
    cast.listeners.clear();
  }
  private receiveCastFrame(reply: Reply) {
    const params = reply.params;
    if (!params || typeof params.sessionId !== 'number' || !reply.sessionId) return;
    // Always acknowledge the compositor immediately, even when no viewer
    // remains or a slow client drops this frame.
    void this.send('Page.screencastFrameAck', { sessionId: params.sessionId }, reply.sessionId).catch(() => {});
    const entry = [...this.casts.entries()].find(([, cast]) => cast.page.cdp === reply.sessionId);
    if (!entry || typeof params.data !== 'string' || params.data.length > MAX_FRAME) return;
    const [id, cast] = entry;
    const page = cast.page;
    const metadata = params.metadata as Data | undefined;
    const width = page.width, height = page.height;
    if (metadata?.deviceWidth !== width || metadata?.deviceHeight !== height) return;
    if (page.changedAt && typeof metadata.timestamp === 'number' && metadata.timestamp < page.changedAt) return;
    const observed = binding(page);
    const image = params.data;
    const publish = (state: BuiltinBrowserState) => {
      if (this.casts.get(id) !== cast || page.width !== width || page.height !== height || !sameBinding(observed, binding(page)) || !sameBinding(observed, state.binding)) return;
      const value = { state, image, width, height };
      cast.last = value;
      for (const listener of cast.listeners) listener.frame(value);
    };
    if (sameBinding(observed, cast.state.binding)) publish(cast.state);
    else if (!cast.refreshing) {
      cast.refreshing = true;
      void this.serial(() => this.stateFor(id)).then(publish).catch(() => {}).finally(() => { cast.refreshing = false; });
    }
  }
  private send(method: string, params: Data = {}, sessionId?: string, timeoutMs = 15_000): Promise<Data> {
    const pipe = this.pipe;
    if (!pipe || pipe.destroyed) return Promise.reject(new Error('builtin_browser_unavailable'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('browser_command_timeout: ' + method)); }, timeoutMs);
      timer.unref();
      this.pending.set(id, { method, resolve, reject, timer });
      pipe.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0', error => {
        if (!error) return;
        clearTimeout(timer); this.pending.delete(id); reject(error);
      });
    });
  }
  private async start() {
    if (this.child) return;
    const binary = executable();
    if (!binary || !this.available()) throw new Error('builtin_browser_unavailable: install Chromium or set GJC_CHROMIUM_PATH');
    const root = process.getuid?.() === 0;
    const uid = Number(process.env.GJC_CHROMIUM_UID);
    const gid = Number(process.env.GJC_CHROMIUM_GID);
    if (root && (!Number.isSafeInteger(uid) || uid <= 0 || !Number.isSafeInteger(gid) || gid <= 0)) throw new Error('builtin_browser_unavailable: configure an unprivileged Chromium user (GJC_CHROMIUM_UID and GJC_CHROMIUM_GID) or run the server unprivileged');
    const profile = process.env.GJC_CHROMIUM_PROFILE || join(dirname(getDatabasePath()), 'chromium-profile');
    await mkdir(profile, { recursive: true, mode: 0o700 });
    await chmod(profile, 0o700);
    if (root) await chown(profile, uid, gid);
    const args = ['--headless=new', '--disable-blink-features=AutomationControlled', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-dev-shm-usage', '--disable-background-networking', '--window-size=1280,800', '--user-data-dir=' + profile, 'about:blank'];
    if (process.env.GJC_CHROMIUM_NO_SANDBOX === '1') args.unshift('--no-sandbox');
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true,
      ...(root ? { uid, gid, env: { HOME: profile, PATH: '/usr/local/bin:/usr/bin:/bin', LANG: process.env.LANG || 'C.UTF-8', XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: join(profile, 'cache') } } : {}) });
    let startupStderr = '';
    let started = false;
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!started) startupStderr = (startupStderr + chunk.toString('utf8')).slice(-8192);
    });
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    this.child = child;
    this.pipe = child.stdio[3] as Writable;
    this.pipe.on('error', error => this.fail(child, error));
    (child.stdio[4] as Readable).on('data', (data: Buffer) => this.read(child, data)).on('error', error => this.fail(child, error))
      .once('end', () => this.fail(child, new Error('browser_control_pipe_closed')));
    child.once('error', error => this.fail(child, error));
    child.once('exit', () => this.fail(child, new Error('browser_process_exited')));
    try {
      // A cold browser launch can take longer on heavily loaded CI or low-power hosts.
      const version = await this.send('Browser.getVersion', {}, undefined, 45_000);
      this.userAgent = String(version.userAgent ?? '').replace(/HeadlessChrome\//gu, 'Chrome/');
      await this.send('Browser.setDownloadBehavior', { behavior: 'deny' });
      await this.send('Target.setDiscoverTargets', { discover: true });
      this.identity = undefined;
      // UA client hints are unavailable on about:blank. Read the installed
      // browser's native identity from a local secure internal page instead.
      // This probe never contacts a website or enters a session's history.
      const probe = String((await this.send('Target.createTarget', { url: 'chrome://version' })).targetId);
      try {
        const cdp = String((await this.send('Target.attachToTarget', { targetId: probe, flatten: true })).sessionId);
        for (let attempt = 0; attempt < 5; attempt++) {
          const identity = await this.send('Runtime.evaluate', {
            expression: `(async()=>({platform:navigator.platform,metadata:navigator.userAgentData?await navigator.userAgentData.getHighEntropyValues(['architecture','bitness','model','platformVersion','fullVersionList','wow64']):undefined}))()`,
            returnByValue: true, awaitPromise: true,
          }, cdp);
          this.identity = (identity.result as Data | undefined)?.value as Data | undefined;
          if (this.identity?.metadata) break;
          await delay(100);
        }
      } finally { await this.send('Target.closeTarget', { targetId: probe }); }
      started = true;
    } catch (error) {
      child.kill();
      this.fail(child, new Error('builtin_browser_unavailable'));
      // Pipe errors often arrive before stderr/exit. Drain bounded startup
      // diagnostics and let the old process release its profile before Retry.
      await Promise.race([closed, delay(1000)]);
      const detail = startupStderr.trim();
      const reason = error instanceof Error ? error.message : String(error);
      console.warn('[Chromium] Startup failed:', detail || reason);
      const hint = /sandbox|namespace|operation not permitted/iu.test(detail)
        ? 'Chromium sandbox initialization failed. Configure the host/container to support sandboxed Chromium; sandboxing has not been disabled.'
        : /SingletonLock|ProcessSingleton|process_singleton|profile appears to be in use|user data directory is already in use/iu.test(detail)
          ? 'Chromium profile is already in use or locked by a previous container. Check the hostname/PID in the server log. Only recover stale locks after confirming no other browser or container uses this profile; otherwise stop the other browser or configure a separate GJC_CHROMIUM_PROFILE.'
          : /permission denied|access denied|cannot create|failed to create/iu.test(detail)
            ? 'Chromium cannot access its profile or runtime directories. Check directory ownership and parent-directory traversal for the configured browser user.'
            : 'Chromium exited before its control connection was ready. Check the server startup log for the launch failure.';
      throw new Error('builtin_browser_unavailable: ' + hint + ' (' + reason + ')');
    }
  }
  private async activate(page: Page) {
    await this.send('Target.activateTarget', { targetId: page.target });
    await this.send('Page.bringToFront', {}, page.cdp);
  }
  private async history(page: Page): Promise<Data> {
    // Chromium can temporarily have no active RenderFrameHost during a
    // cross-document navigation. Retry this read-only operation, not input.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send('Page.getNavigationHistory', {}, page.cdp);
      } catch (error) {
        if (attempt >= 20 || !(error instanceof Error) || !error.message.includes('Not attached to an active page')) throw error;
        await this.send('Target.activateTarget', { targetId: page.target });
        await delay(100);
      }
    }
  }
  private async stateFor(id: string): Promise<BuiltinBrowserState> {
    const page = this.pages.get(id);
    if (!page) return { sessionId: id, activeTabId: null, tabs: [], binding: null, profileMode: 'persistent' };
    const history = await this.history(page);
    const entries = history.entries as Data[];
    const index = Number(history.currentIndex);
    const current = entries[index];
    const state: BuiltinBrowserState = { sessionId: id, activeTabId: page.target, tabs: [{ id: page.target, title: String(current?.title ?? ''), url: page.url, loading: false, canGoBack: index > 0, canGoForward: index < entries.length - 1 }], binding: binding(page), profileMode: 'persistent' };
    const cast = this.casts.get(id);
    if (cast) cast.state = state;
    return state;
  }
  state(id: string) { return this.serial(() => this.stateFor(id)); }
  open(id: string, payload: { url?: string }, signal?: AbortSignal) {
    return this.serial(async () => {
      signal?.throwIfAborted();
      const destination = payload.url ? url(payload.url) : undefined;
      await this.start();
      let page = this.pages.get(id);
      if (!page) {
        if (this.pages.size >= MAX_PAGES) throw new Error('browser_in_use: close another session browser');
        const target = String((await this.send('Target.createTarget', { url: 'about:blank' })).targetId);
        try {
          const cdp = String((await this.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId);
          page = { target, cdp, epoch: randomUUID(), document: 0, url: 'about:blank', width: WIDTH, height: HEIGHT };
          this.pages.set(id, page);
          await this.send('Page.enable', {}, cdp);
          // Keep the installed Chromium's platform/version/client hints consistent;
          // only remove the headless product marker for the interactive browser.
          const native = this.identity;
          if (this.userAgent && native?.metadata) await this.send('Emulation.setUserAgentOverride', {
            userAgent: this.userAgent,
            ...(typeof native?.platform === 'string' ? { platform: native.platform } : {}),
            ...(native?.metadata ? { userAgentMetadata: native.metadata } : {}),
          }, cdp);
          await this.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false }, cdp);
          const tree = (await this.send('Page.getFrameTree', {}, cdp)).frameTree as { frame: { id: string; url: string } };
          page.root = tree.frame.id; page.url = tree.frame.url;
        } catch (error) { this.pages.delete(id); await this.send('Target.closeTarget', { targetId: target }).catch(() => {}); throw error; }
      }
      if (destination) { await this.activate(page); page.document++; page.changedAt = Date.now() / 1000; await this.navigate(page, destination); }
      return this.stateFor(id);
    });
  }
  private async navigate(page: Page, destination: string) {
    const result = await this.send('Page.navigate', { url: destination }, page.cdp);
    if (result.errorText) throw new Error(String(result.errorText));
  }
  private async evaluate(page: Page, expression: string): Promise<unknown> {
    const response = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false, userGesture: true }, page.cdp);
    if (response.exceptionDetails) throw new Error('Browser action failed in page.');
    return (response.result as Data | undefined)?.value;
  }
  command(id: string, command: BuiltinBrowserCommand, expected: BuiltinBrowserBinding, signal?: AbortSignal) {
    return this.serial(async () => {
      signal?.throwIfAborted();
      const page = this.pages.get(id); if (!page) throw new Error('browser_not_found');
      check(page, expected);
      if (!command || typeof command.action !== 'string') throw new Error('invalid_browser_command');
      await this.activate(page);
      check(page, expected);
      switch (command.action) {
        case 'navigate': page.document++; page.changedAt = Date.now() / 1000; await this.navigate(page, url(command.url)); break;
        case 'reload': page.document++; page.changedAt = Date.now() / 1000; await this.send('Page.reload', {}, page.cdp); break;
        case 'back': case 'forward': {
          const history = await this.history(page);
          const entries = history.entries as Data[];
          const entry = entries[Number(history.currentIndex) + (command.action === 'back' ? -1 : 1)];
          if (entry) { page.document++; page.changedAt = Date.now() / 1000; await this.send('Page.navigateToHistoryEntry', { entryId: entry.id }, page.cdp); }
          break;
        }
        case 'observe': return { state: await this.stateFor(id), text: await this.evaluate(page, 'document.body?.innerText?.slice(0,24000) ?? ""') };
        case 'extract': {
          const selector = command.selector ?? 'body';
          if (typeof selector !== 'string' || selector.length > 4096) throw new Error('invalid_selector');
          const field = command.format === 'html' ? 'outerHTML' : 'innerText';
          return { text: await this.evaluate(page, 'document.querySelector(' + JSON.stringify(selector) + ')?.' + field + '?.slice(0,24000) ?? ""') };
        }
        case 'click': case 'fill': {
          if (typeof command.selector !== 'string' || !command.selector || command.selector.length > 4096) throw new Error('invalid_selector');
          const selector = JSON.stringify(command.selector);
          if (command.action === 'click') {
            await this.evaluate(page, '(()=>{const e=document.querySelector(' + selector + ');if(!e)throw Error("missing element");e.click();return true})()');
          } else {
            if (typeof command.text !== 'string' || Buffer.byteLength(command.text) > 65536) throw new Error('invalid_text');
            await this.evaluate(page, '(()=>{const e=document.querySelector(' + selector + ');if(!e)throw Error("missing element");e.focus();if(typeof e.select==="function")e.select();return true})()');
            await this.send('Input.insertText', { text: command.text }, page.cdp);
          }
          break;
        }
        default: throw new Error('invalid_browser_command');
      }
      return this.stateFor(id);
    });
  }
  private async resizePage(page: Page, viewport?: { width: number; height: number }) {
    if (!viewport) return;
    const { width, height } = viewport;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 32 || height < 32 || width > 4096 || height > 4096 || width * height > 8_388_608) throw new Error('invalid_browser_viewport');
    if (page.width !== width || page.height !== height) {
      await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, page.cdp);
      page.width = width; page.height = height;
    }
  }
  /** Push compositor frames only while an authenticated panel is watching. */
  streamFrames(id: string, viewport: { width: number; height: number } | undefined, listener: FrameListener, signal: AbortSignal) {
    const release = () => {
      void this.serial(async () => {
        const cast = this.casts.get(id);
        if (!cast || !cast.listeners.delete(listener) || cast.listeners.size) return;
        this.casts.delete(id);
        await this.send('Page.stopScreencast', {}, cast.page.cdp).catch(() => {});
      }).catch(() => {});
    };
    signal.addEventListener('abort', release, { once: true });
    return this.serial(async () => {
      signal.throwIfAborted();
      const page = this.pages.get(id); if (!page) throw new Error('browser_not_found');
      await this.resizePage(page, viewport);
      await this.activate(page);
      const state = await this.stateFor(id);
      signal.throwIfAborted();
      const existing = this.casts.get(id);
      if (existing) {
        existing.listeners.add(listener);
        const last = existing.last;
        if (last && last.width === page.width && last.height === page.height && sameBinding(last.state.binding, state.binding)) listener.frame(last);
        return;
      }
      const cast: Cast = { page, state, listeners: new Set([listener]), refreshing: false };
      this.casts.set(id, cast);
      try { await this.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 }, page.cdp); }
      catch (error) { this.endCast(id); throw error; }
    }).catch(error => { signal.removeEventListener('abort', release); release(); throw error; });
  }
  frame(id: string, viewport?: { width: number; height: number }) {
    const key = JSON.stringify([id, viewport?.width, viewport?.height]);
    const existing = this.frameReads.get(key);
    if (existing) return existing;
    const read = this.serial(async () => {
      const page = this.pages.get(id); if (!page) throw new Error('browser_not_found');
      await this.resizePage(page, viewport);
      await this.activate(page);
      const before = binding(page);
      const result = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 65, fromSurface: true }, page.cdp);
      check(page, before);
      return { state: await this.stateFor(id), image: result.data, width: page.width, height: page.height };
    });
    this.frameReads.set(key, read);
    void read.finally(() => { if (this.frameReads.get(key) === read) this.frameReads.delete(key); }).catch(() => {});
    return read;
  }
  input(id: string, input: Data, expected: BuiltinBrowserBinding) {
    return this.serial(async () => {
      const page = this.pages.get(id); if (!page) throw new Error('browser_not_found');
      check(page, expected);
      if (input.viewport && (typeof input.viewport !== 'object' || (input.viewport as Data).width !== page.width || (input.viewport as Data).height !== page.height)) throw new Error('browser_viewport_changed');
      await this.activate(page);
      check(page, expected);
      if (input.kind === 'text' && typeof input.text === 'string' && Buffer.byteLength(input.text) <= 8192) {
        await this.send('Input.insertText', { text: input.text }, page.cdp);
      } else if (input.kind === 'key' && typeof input.key === 'string' && ['Enter','Tab','Backspace','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Delete','Home','End'].includes(input.key)) {
        const key = input.key;
        const codes: Record<string, number> = { Enter: 13, Tab: 9, Backspace: 8, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Delete: 46, Home: 36, End: 35 };
        const params = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] };
        await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(key === 'Enter' ? { text: '\r' } : {}) }, page.cdp);
        await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params }, page.cdp);
      } else if ((input.kind === 'click' || input.kind === 'scroll') && typeof input.x === 'number' && typeof input.y === 'number' && input.x >= 0 && input.x < page.width && input.y >= 0 && input.y < page.height) {
        const { x, y } = input;
        if (input.kind === 'click') {
          await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, page.cdp);
          await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, page.cdp);
        } else {
          if (typeof input.deltaY !== 'number' || !Number.isFinite(input.deltaY)) throw new Error('invalid_scroll');
          await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: Math.max(-1000, Math.min(1000, input.deltaY)) }, page.cdp);
        }
      } else throw new Error('invalid_browser_input');
      return this.stateFor(id);
    });
  }
  close(id: string) {
    return this.serial(async () => {
      const page = this.pages.get(id); if (!page) return { closed: false };
      this.endCast(id);
      await this.send('Target.closeTarget', { targetId: page.target });
      this.pages.delete(id);
      return { closed: true };
    });
  }
  async shutdown() {
    this.stopping = true;
    await this.queue.catch(() => {});
    const child = this.child;
    if (!child) return;
    this.closingChild = child;
    const closed = new Promise<true>(resolve => child.once('close', () => resolve(true)));
    const waitForClose = async (ms: number) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([closed, new Promise<false>(resolve => { timeout = setTimeout(() => resolve(false), ms); })]);
      } finally { if (timeout) clearTimeout(timeout); }
    };
    // Bound the entire close handshake, including a missing CDP reply.
    void this.send('Browser.close').catch(() => {});
    try {
      if (!await waitForClose(15_000)) {
        child.kill('SIGKILL');
        if (!await waitForClose(5_000)) throw new Error('browser_shutdown_timeout');
      }
    } finally {
      this.fail(child, new Error('browser_shutdown'));
      this.closingChild = undefined;
    }
  }
}
