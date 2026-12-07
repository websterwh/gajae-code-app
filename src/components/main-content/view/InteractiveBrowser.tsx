import { ArrowLeft, ArrowRight, ChevronDown, Globe2, Home, Keyboard, Loader2, Maximize2, Minimize2, PanelRightClose, RotateCw, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent, WheelEvent } from 'react';

import { isBuiltinBrowserState, type BuiltinBrowserState } from '../../../../shared/builtinBrowserProtocol';
import { authenticatedFetch } from '../../../utils/api';

function destination(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'about:blank';
  if (/^[a-z][a-z\d+.-]*:\/\//iu.test(trimmed) || trimmed === 'about:blank') return trimmed;
  if (!/\s/u.test(trimmed) && (trimmed.includes('.') || /^localhost(?::|$)/u.test(trimmed))) return (/^(localhost|127\.0\.0\.1)(?::|\/|$)/u.test(trimmed) ? 'http://' : 'https://') + trimmed;
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(trimmed);
}

const iconButton = 'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30';

type Frame = { state: BuiltinBrowserState; image: string; width: number; height: number };
export default function InteractiveBrowser({ sessionId, initialUrl, onClose }: { sessionId: string; initialUrl?: string; onClose: () => void }) {
  const [address, setAddress] = useState(initialUrl ?? '');
  const addressDirty = useRef(false);
  const addressRevision = useRef(0);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [browserState, setBrowserState] = useState<BuiltinBrowserState | null>(null);
  const currentState = useRef<BuiltinBrowserState | null>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [homeQuery, setHomeQuery] = useState('');
  const latest = useRef<Frame | null>(null);
  const actionPending = useRef(false);
  const inputTail = useRef<Promise<void>>(Promise.resolve());
  const inputCount = useRef(0);
  const inputScope = useRef<AbortController | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const [streamAttempt, setStreamAttempt] = useState(0);
  const root = '/api/browser/' + encodeURIComponent(sessionId);
  const request = useCallback(async (suffix: string, method = 'GET', body?: unknown, signal?: AbortSignal) => {
    const response = await authenticatedFetch(root + suffix, { method, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json();
    if (!response.ok) {
      // Endpoint/status only: never log typed text, page screenshots or cookies.
      console.error('Interactive browser request failed:', method, root + suffix, response.status);
      throw new Error(typeof result.error === 'string' ? result.error : 'Browser request failed.');
    }
    return result;
  }, [root]);

  const applyState = useCallback((value: BuiltinBrowserState) => {
    // Frames and command responses can cross in transit; never regress to an
    // older document or reuse that document's binding for a later action.
    const before = currentState.current?.binding, after = value.binding;
    if (before && after && before.windowEpoch === after.windowEpoch && before.documentEpoch > after.documentEpoch) return;
    currentState.current = value;
    setBrowserState(value);
    if (!addressDirty.current) setAddress(value.tabs[0]?.url === 'about:blank' ? '' : value.tabs[0]?.url ?? '');
  }, []);
  useEffect(() => {
    const scope = new AbortController();
    inputScope.current = scope;
    return () => { scope.abort(); if (inputScope.current === scope) inputScope.current = null; };
  }, [sessionId, visible]);
  useEffect(() => {
    const changed = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setReady(false);
    void request('/open', 'POST', initialUrl ? { url: initialUrl } : {}, controller.signal).then(value => {
      if (!controller.signal.aborted) { if (isBuiltinBrowserState(value, sessionId)) applyState(value); setReady(true); }
    }).catch(reason => { if (!controller.signal.aborted) setError(String(reason.message ?? reason)); });
    return () => controller.abort();
  }, [attempt, initialUrl, request, sessionId, applyState]);

  useEffect(() => {
    if (!ready || !visible) return;
    const controller = new AbortController();
    const decoder = new TextDecoder();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const connect = async () => {
      try {
        const response = await authenticatedFetch(root + '/stream' + (viewport ? '?width=' + viewport.width + '&height=' + viewport.height : ''), { signal: controller.signal });
        if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) throw new Error('Live browser stream unavailable.');
        reader = response.body.getReader();
        let pending = '';
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          let newline: number;
          while ((newline = pending.indexOf('\n')) !== -1) {
            const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
            if (!line || controller.signal.aborted) continue;
            const next = JSON.parse(line) as Frame;
            if (typeof next.image !== 'string' || !isBuiltinBrowserState(next.state, sessionId) || !Number.isInteger(next.width) || !Number.isInteger(next.height) || next.width < 32 || next.height < 32) continue;
            const before = currentState.current?.binding, after = next.state.binding;
            if (before && after && (before.windowEpoch !== after.windowEpoch || before.documentEpoch > after.documentEpoch)) continue;
            latest.current = next; setFrame(next); applyState(next.state);
          }
          if (pending.length > 16 * 1024 * 1024) throw new Error('Browser frame too large.');
        }
        if (!controller.signal.aborted) setError('Live browser disconnected. Reconnect to continue.');
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Live browser disconnected.');
      } finally { reader?.releaseLock(); }
    };
    void connect();
    return () => { controller.abort(); void reader?.cancel().catch(() => {}); };
  }, [ready, visible, root, viewport, sessionId, streamAttempt, applyState]);
  useEffect(() => {
    const element = surface.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout>;
    const observer = new ResizeObserver(() => {
      const rect = element.getBoundingClientRect();
      if (rect.width < 32 || rect.height < 32) return;
      const width = Math.min(4096, Math.round(rect.width));
      const height = Math.min(4096, Math.round(rect.height));
      const ratio = Math.min(1, Math.sqrt(8_388_608 / (width * height)));
      const next = { width: Math.floor(width * ratio), height: Math.floor(height * ratio) };
      clearTimeout(timer);
      timer = setTimeout(() => setViewport(old => old?.width === next.width && old.height === next.height ? old : next), 160);
    });
    observer.observe(element);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, []);
  async function action(suffix: string, body: unknown) {
    const expected = (suffix === '/input' ? latest.current?.state : currentState.current)?.binding;
    const scope = inputScope.current;
    if (!expected || !scope || scope.signal.aborted || actionPending.current) return false;
    actionPending.current = true;
    setBusy(true);
    setError('');
    try {
      const value = await request(suffix, 'POST', { ...(body as object), expected }, scope.signal);
      if (scope.signal.aborted) return false;
      if (isBuiltinBrowserState(value, sessionId)) applyState(value);
      return true;
    } catch (reason) {
      if (scope.signal.aborted || (reason instanceof Error && reason.message === 'browser_viewport_changed')) return false;
      setError(reason instanceof Error ? reason.message : 'Browser action failed.');
      return false;
    } finally { actionPending.current = false; setBusy(false); }
  }
  function sendInput(input: unknown) {
    const expected = latest.current?.state.binding;
    const scope = inputScope.current;
    if (!expected || !scope || scope.signal.aborted || actionPending.current || inputCount.current >= 32) return;
    inputCount.current++;
    inputTail.current = inputTail.current.then(async () => {
      if (scope.signal.aborted) return;
      try {
        const value = await request('/input', 'POST', { input, expected }, scope.signal);
        if (!scope.signal.aborted && isBuiltinBrowserState(value, sessionId)) applyState(value);
      } catch (reason) {
        if (scope.signal.aborted || (reason instanceof Error && /browser_(viewport|document)_changed/u.test(reason.message))) return;
        setError(reason instanceof Error ? reason.message : 'Browser input failed.');
      }
    }).finally(() => { inputCount.current--; });
  }
  async function navigate(command: { action: 'navigate'; url: string } | { action: 'back' | 'forward' | 'reload' }) {
    const revision = addressRevision.current;
    if (await action('/command', { command }) && addressRevision.current === revision) {
      addressDirty.current = false;
      setAddress(currentState.current?.tabs[0]?.url === 'about:blank' ? '' : currentState.current?.tabs[0]?.url ?? '');
    }
  }
  function point(event: MouseEvent<HTMLImageElement> | WheelEvent<HTMLImageElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const width = latest.current?.width ?? 1280;
    const height = latest.current?.height ?? 800;
    return { x: Math.min(width - 1, Math.max(0, (event.clientX - rect.left) / rect.width * width)), y: Math.min(height - 1, Math.max(0, (event.clientY - rect.top) / rect.height * height)), viewport: { width, height } };
  }
  const tab = browserState?.tabs[0];
  const home = Boolean(browserState && (!tab?.url || tab.url === 'about:blank'));
  const pageTitle = home ? 'New tab' : tab?.title || 'Browser';
  return <section aria-label="Interactive browser" className={expanded
    ? 'fixed inset-0 z-50 flex min-h-0 flex-col overflow-hidden bg-background'
    : 'flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-border/60 bg-background'}>
    <header className="shrink-0 border-b border-border/60 bg-muted/25">
      <div className="flex h-11 items-center gap-2 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-muted-foreground">
          <Globe2 className="size-3.5 shrink-0" aria-hidden /><span>Browser</span>
        </div>
        <button type="button" aria-label={expanded ? 'Restore browser size' : 'Expand browser'} title={expanded ? 'Restore size' : 'Expand browser'} className={iconButton} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}</button>
        <button type="button" aria-label="Hide" title="Hide browser" className={iconButton} onClick={onClose}><PanelRightClose className="size-4" /></button>
      </div>
      <div className="mx-3 flex h-9 max-w-60 items-center gap-2 rounded-t-xl border border-b-0 border-border/60 bg-background px-3 text-xs">
        {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden /> : <Globe2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 flex-1 truncate" title={tab?.url}>{pageTitle}</span>
        <button type="button" aria-label="Close tab" title="Close tab" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => { void request('', 'DELETE').then(onClose).catch(reason => setError(String(reason))); }}><X className="size-3" /></button>
      </div>
    </header>
    <div className="flex shrink-0 items-center gap-0.5 border-b border-border/60 bg-background px-2 py-2">
      <button type="button" aria-label="Back" title="Back" className={iconButton} disabled={!tab?.canGoBack || busy} onClick={() => { void navigate({ action: 'back' }); }}><ArrowLeft className="size-4" /></button>
      <button type="button" aria-label="Forward" title="Forward" className={iconButton} disabled={!tab?.canGoForward || busy} onClick={() => { void navigate({ action: 'forward' }); }}><ArrowRight className="size-4" /></button>
      <button type="button" aria-label="Reload" title="Reload" className={iconButton} disabled={!browserState || busy} onClick={() => { void navigate({ action: 'reload' }); }}><RotateCw className={'size-3.5' + (busy ? ' animate-spin' : '')} /></button>
      <form className="mx-1 flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-border/50 bg-muted/45 px-2.5 focus-within:border-ring/50 focus-within:ring-2 focus-within:ring-ring/10" onSubmit={event => { event.preventDefault(); void navigate({ action: 'navigate', url: destination(address) }); }}>
        <Globe2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <input aria-label="Browser address" className="h-8 w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground" placeholder="Search or enter a URL" autoComplete="off" spellCheck={false} value={address} onFocus={event => event.currentTarget.select()} onChange={event => { addressDirty.current = true; addressRevision.current++; setAddress(event.target.value); }} />
        <button type="submit" aria-label="Go" title="Go" className="shrink-0 rounded text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={!browserState || busy}><ArrowRight className="size-3.5" /></button>
      </form>
      <button type="button" aria-label="New tab page" title="New tab page" className={iconButton} disabled={!browserState || busy} onClick={() => { setHomeQuery(''); void navigate({ action: 'navigate', url: 'about:blank' }); }}><Home className="size-3.5" /></button>
    </div>
    <div ref={surface} className="relative min-h-0 flex-1 overflow-hidden bg-muted/15">
      {busy && <div role="progressbar" aria-label="Loading page" className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-primary/60" />}
      {error && <div role="alert" className="absolute inset-x-0 top-0 z-20 border-b border-destructive/15 bg-background px-4 py-3 text-xs leading-relaxed text-destructive shadow-sm">{error}{!ready ? <button type="button" className="mt-2 block rounded-lg border border-destructive/25 px-3 py-1.5 font-medium" onClick={() => setAttempt(value => value + 1)}>Retry opening browser</button> : <button type="button" className="mt-2 block rounded-lg border border-destructive/25 px-3 py-1.5 font-medium" onClick={() => { setError(''); setStreamAttempt(value => value + 1); }}>Reconnect browser</button>}</div>}
      {home ? <div className="absolute inset-0 overflow-auto"><div className="flex min-h-full flex-col items-center justify-center px-5 py-12 sm:px-8">
        <div className="mb-5 flex size-14 items-center justify-center rounded-2xl border border-border/60 bg-background shadow-sm"><Globe2 className="size-6 text-muted-foreground" strokeWidth={1.4} aria-hidden /></div>
        <h2 className="text-center text-2xl font-medium tracking-tight text-foreground">Browse the web</h2>
        <p className="mt-2 text-center text-sm text-muted-foreground">Search the web or open a website.</p>
        <form className="mt-7 flex w-full max-w-md items-center gap-3 rounded-2xl border border-border/70 bg-background p-2 pl-4 shadow-sm focus-within:border-ring/50 focus-within:ring-2 focus-within:ring-ring/10" onSubmit={event => { event.preventDefault(); void navigate({ action: 'navigate', url: destination(homeQuery) }); }}>
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input aria-label="Search the web or enter a URL" className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" placeholder="Search or enter a website" value={homeQuery} onChange={event => setHomeQuery(event.target.value)} />
          <button type="submit" aria-label="Open website or search" disabled={!homeQuery.trim() || busy} className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground text-background transition-opacity hover:opacity-85 disabled:opacity-25"><ArrowRight className="size-4" /></button>
        </form>
        <div className="mt-7 flex w-full max-w-md justify-center gap-3">{[{ name: 'GitHub', url: 'https://github.com', mark: 'G' }, { name: 'Wikipedia', url: 'https://www.wikipedia.org', mark: 'W' }, { name: 'Google', url: 'https://www.google.com', mark: 'G' }].map(site => <button key={site.name} type="button" disabled={busy} onClick={() => { void navigate({ action: 'navigate', url: site.url }); }} className="group flex min-w-0 flex-1 flex-col items-center gap-2 rounded-xl px-3 py-3 transition-colors hover:bg-foreground/5 disabled:opacity-40"><span className="flex size-11 items-center justify-center rounded-xl border border-border/60 bg-background font-serif text-lg text-foreground shadow-xs">{site.mark}</span><span className="text-xs text-muted-foreground group-hover:text-foreground">{site.name}</span></button>)}</div>
        <p className="mt-10 max-w-xs text-center text-xs leading-relaxed text-muted-foreground/70">Your sign-ins stay with this browser across conversations.</p>
      </div></div> : frame ? <img alt="Interactive Chromium page" className="absolute inset-0 block h-full w-full cursor-default bg-white select-none" draggable={false} tabIndex={0} src={'data:image/jpeg;base64,' + frame.image}
        onClick={event => { event.currentTarget.focus(); sendInput({ kind: 'click', ...point(event) }); }}
        onWheel={event => { event.stopPropagation(); sendInput({ kind: 'scroll', ...point(event), deltaY: event.deltaY }); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.key.length === 1) { event.preventDefault(); sendInput({ kind: 'text', text: event.key }); }
          else if (['Enter','Tab','Backspace','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Delete','Home','End'].includes(event.key)) { event.preventDefault(); sendInput({ kind: 'key', key: event.key }); }
        }}
        onPaste={event => { const value = event.clipboardData.getData('text/plain'); if (value) { event.preventDefault(); sendInput({ kind: 'text', text: value }); } }} /> : !error && <div role="status" className="flex h-full min-h-60 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><Loader2 className="size-5 animate-spin" aria-hidden />Opening Chromium…</div>}
    </div>
    {!home && frame && <div className="shrink-0 border-t border-border/60 bg-background">
      {keyboardOpen && <div className="space-y-2 border-b border-border/50 p-3">
        <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); if (!text) return; const submitted = text; void action('/input', { input: { kind: 'text', text: submitted } }).then(sent => { if (sent) setText(current => current === submitted ? '' : current); }); }}>
          <input aria-label="Type into focused browser field" className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-muted/30 px-3 text-sm outline-none focus:ring-2 focus:ring-ring/20" value={text} onChange={event => setText(event.target.value)} placeholder="Text for the selected field" type="password" autoComplete="off" />
          <button type="submit" className="h-9 rounded-lg bg-foreground px-3 text-xs font-medium text-background disabled:opacity-30" disabled={!browserState || busy || !text}>Type</button>
        </form>
        <div className="flex flex-wrap gap-1.5">{['Enter','Tab','Backspace','Escape','ArrowUp','ArrowDown'].map(key => <button key={key} type="button" className="rounded-md border border-border/70 bg-muted/25 px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted disabled:opacity-30" disabled={!browserState || busy} onClick={() => { void action('/input', { input: { kind: 'key', key } }); }}>{key}</button>)}</div>
      </div>}
      <div className="flex h-9 items-center justify-between gap-2 px-3 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate" title={tab?.url}>{tab?.url ? (() => { try { return new URL(tab.url).hostname; } catch { return tab.url; } })() : 'Browser'}</span>
        <button type="button" aria-label="Keyboard controls" aria-expanded={keyboardOpen} className="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-muted hover:text-foreground" onClick={() => setKeyboardOpen(value => !value)}><Keyboard className="size-3.5" />Type<ChevronDown className={'size-3 transition-transform' + (keyboardOpen ? ' rotate-180' : '')} /></button>
      </div>
    </div>}
  </section>;
}
