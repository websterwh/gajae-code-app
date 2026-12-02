import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent, WheelEvent } from 'react';

import type { BuiltinBrowserState } from '../../../../shared/builtinBrowserProtocol';
import { authenticatedFetch } from '../../../utils/api';

type Frame = { state: BuiltinBrowserState; image: string; width: number; height: number };
export default function InteractiveBrowser({ sessionId, initialUrl, onClose }: { sessionId: string; initialUrl?: string; onClose: () => void }) {
  const [address, setAddress] = useState(initialUrl ?? '');
  const addressDirty = useRef(false);
  const addressRevision = useRef(0);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const latest = useRef<Frame | null>(null);
  const inFlight = useRef(false);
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

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setReady(false);
    void request('/open', 'POST', initialUrl ? { url: initialUrl } : {}, controller.signal).then(() => {
      if (!controller.signal.aborted) setReady(true);
    }).catch(reason => { if (!controller.signal.aborted) setError(String(reason.message ?? reason)); });
    return () => controller.abort();
  }, [attempt, initialUrl, request]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const value = await request('/frame', 'GET', undefined, signal) as Frame;
      if (!signal?.aborted) {
        latest.current = value; setFrame(value); setError('');
        if (!addressDirty.current) setAddress(value.state.tabs[0]?.url ?? '');
      }
    } catch (reason) { if (!signal?.aborted) setError(reason instanceof Error ? reason.message : 'Frame unavailable.'); }
    finally { inFlight.current = false; }
  }, [request]);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const tick = () => { if (!document.hidden) void refresh(controller.signal); };
    tick();
    const timer = setInterval(tick, 900);
    return () => { controller.abort(); clearInterval(timer); };
  }, [ready, refresh]);
  async function action(suffix: string, body: unknown) {
    const expected = latest.current?.state.binding;
    if (!expected || busy) return false;
    setBusy(true);
    try { await request(suffix, 'POST', { ...(body as object), expected }); await refresh(); return true; }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Browser action failed.'); return false; }
    finally { setBusy(false); }
  }
  async function navigate(command: { action: 'navigate'; url: string } | { action: 'back' | 'forward' | 'reload' }) {
    const revision = addressRevision.current;
    if (await action('/command', { command }) && addressRevision.current === revision) {
      addressDirty.current = false;
      setAddress(latest.current?.state.tabs[0]?.url ?? '');
    }
  }
  function point(event: MouseEvent<HTMLImageElement> | WheelEvent<HTMLImageElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.min(1279, Math.max(0, (event.clientX - rect.left) / rect.width * 1280)), y: Math.min(799, Math.max(0, (event.clientY - rect.top) / rect.height * 800)) };
  }
  const tab = frame?.state.tabs[0];
  return <section aria-label="Interactive browser" className="flex h-full min-w-0 flex-col gap-2 overflow-auto border-l border-border bg-background p-2">
    <div className="flex items-center justify-between gap-2"><strong className="text-sm">Browser</strong><button type="button" onClick={onClose}>Hide</button><button type="button" onClick={() => { void request('', 'DELETE').then(onClose).catch(reason => setError(String(reason))); }}>Close tab</button></div>
    <form className="flex gap-1" onSubmit={event => { event.preventDefault(); void navigate({ action: 'navigate', url: address }); }}>
      <input aria-label="Browser address" className="min-w-0 flex-1 rounded border border-border bg-background p-1 text-sm" placeholder={tab?.url ?? 'https://…'} value={address} onChange={event => { addressDirty.current = true; addressRevision.current++; setAddress(event.target.value); }} />
      <button type="submit" disabled={!frame || busy}>Go</button>
    </form>
    <div className="flex flex-wrap gap-3 text-xs">
      <button type="button" disabled={!tab?.canGoBack || busy} onClick={() => { void navigate({ action: 'back' }); }}>Back</button>
      <button type="button" disabled={!tab?.canGoForward || busy} onClick={() => { void navigate({ action: 'forward' }); }}>Forward</button>
      <button type="button" disabled={!frame || busy} onClick={() => { void navigate({ action: 'reload' }); }}>Reload</button>
    </div>
    {tab && <div className="truncate text-xs text-muted-foreground" title={tab.url}>{tab.title || tab.url} · {tab.url}</div>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    {error && !ready && <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry opening browser</button>}
    {frame ? <img alt="Interactive Chromium page" className="w-full cursor-crosshair rounded border border-border" draggable={false} src={'data:image/jpeg;base64,' + frame.image} onClick={event => { void action('/input', { input: { kind: 'click', ...point(event) } }); }} onWheel={event => { void action('/input', { input: { kind: 'scroll', ...point(event), deltaY: event.deltaY } }); }} /> : !error && <p className="text-xs text-muted-foreground">Opening Chromium…</p>}
    <form className="flex gap-1" onSubmit={event => { event.preventDefault(); if (!text) return; const submitted = text; void action('/input', { input: { kind: 'text', text: submitted } }).then(sent => { if (sent) setText(current => current === submitted ? '' : current); }); }}>
      <input aria-label="Type into focused browser field" className="min-w-0 flex-1 rounded border border-border bg-background p-1 text-sm" value={text} onChange={event => setText(event.target.value)} placeholder="Type into focused field" type="password" autoComplete="off" />
      <button type="submit" disabled={!frame || busy || !text}>Type</button>
    </form>
    <div className="flex flex-wrap gap-3 text-xs">{['Enter','Tab','Backspace','Escape','ArrowUp','ArrowDown'].map(key => <button key={key} type="button" disabled={!frame || busy} onClick={() => { void action('/input', { input: { kind: 'key', key } }); }}>{key}</button>)}</div>
    <p className="text-xs text-muted-foreground">Click the page to focus or interact. Hide keeps the tab and stops frame capture; Close tab returns future agent turns to their normal browser.</p>
  </section>;
}
