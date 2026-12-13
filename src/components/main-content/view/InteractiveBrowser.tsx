import { ArrowLeft, ArrowRight, ExternalLink, Globe2, Loader2, Maximize2, Minimize2, PanelRightClose, Plus, RotateCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { hasNativeEmbeddedBrowser, sendNativeBrowserRequest, type NativeBrowserBounds, type NativeBrowserEvent } from '../../../utils/nativeEmbeddedBrowser';

const iconButton = 'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30';

/** Browser destinations are always HTTP(S), a search, or an empty tab. */
function destination(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'about:blank') return 'about:blank';
  if (/^https?:\/\//iu.test(trimmed)) {
    try { return new URL(trimmed).href; } catch { /* Search malformed input. */ }
  } else if (!/^[a-z][a-z\d+.-]*:/iu.test(trimmed) && !/\s/u.test(trimmed) && (trimmed.includes('.') || /^localhost(?::|$)/iu.test(trimmed))) {
    const local = /^(?:localhost|127\.0\.0\.1)(?::|\/|$)/iu.test(trimmed);
    try { return new URL((local ? 'http://' : 'https://') + trimmed).href; } catch { /* Search malformed input. */ }
  }
  return 'https://www.bing.com/search?q=' + encodeURIComponent(trimmed);
}

type Navigation = { entries: string[]; index: number; revision: number };
type BrowserTab = Navigation & { id: string; title: string | null; loading: boolean; error: string | null };
type NativeTabsSnapshot = {
  sessionId: string;
  prefix: string;
  nextId: number;
  tabs: BrowserTab[];
  activeId: string;
  openedIds: string[];
};

const NATIVE_TABS_KEY = 'gajae-native-browser-tabs-v1';

function restoreNativeTabs(sessionId: string): NativeTabsSnapshot | null {
  try {
    const raw = sessionStorage.getItem(NATIVE_TABS_KEY);
    if (!raw || raw.length > 65536) return null;
    const snapshot: unknown = JSON.parse(raw);
    if (!snapshot || typeof snapshot !== 'object') return null;
    const saved = snapshot as Partial<NativeTabsSnapshot>;
    if (saved.sessionId !== sessionId || typeof saved.prefix !== 'string' || !saved.prefix.startsWith(sessionId + ':')
      || !Number.isSafeInteger(saved.nextId) || saved.nextId! < 1 || saved.nextId! > 100000
      || !Array.isArray(saved.tabs) || saved.tabs.length < 1 || saved.tabs.length > 24
      || !Array.isArray(saved.openedIds) || saved.openedIds.length > 24
      || typeof saved.activeId !== 'string') return null;
    const ids = new Set<string>();
    for (const tab of saved.tabs) {
      if (!tab || typeof tab.id !== 'string' || !tab.id.startsWith(saved.prefix + ':')
        || tab.id.length > 256 || ids.has(tab.id) || !Array.isArray(tab.entries)
        || tab.entries.length < 1 || tab.entries.length > 100 || !Number.isSafeInteger(tab.index)
        || tab.index < 0 || tab.index >= tab.entries.length
        || tab.entries.some(value => typeof value !== 'string' || value.length > 8192
          || (value !== 'about:blank' && !/^https?:\/\//iu.test(value)))) return null;
      ids.add(tab.id);
    }
    if (!ids.has(saved.activeId) || saved.openedIds.some(id => !ids.has(id))) return null;
    return saved as NativeTabsSnapshot;
  } catch {
    return null;
  }
}

function makeTab(id: string, url: string): BrowserTab {
  return { id, entries: [url], index: 0, revision: 0, title: null, loading: url !== 'about:blank', error: null };
}
function tabUrl(tab: BrowserTab): string { return tab.entries[tab.index]; }
function tabTitle(tab: BrowserTab): string {
  const url = tabUrl(tab);
  if (url === 'about:blank') return 'New tab';
  if (tab.title) return tab.title;
  try { return new URL(url).hostname; } catch { return 'Browser'; }
}
function withNavigation(tab: BrowserTab, observed: string): BrowserTab {
  if (tabUrl(tab) === observed) return tab;
  if (tab.index > 0 && tab.entries[tab.index - 1] === observed) return { ...tab, index: tab.index - 1 };
  if (tab.index + 1 < tab.entries.length && tab.entries[tab.index + 1] === observed) return { ...tab, index: tab.index + 1 };
  return { ...tab, entries: [...tab.entries.slice(0, tab.index + 1), observed], index: tab.index + 1, revision: tab.revision + 1 };
}

function childBounds(element: HTMLDivElement | null): NativeBrowserBounds | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const width = Math.min(rect.right, window.innerWidth) - x;
  const height = Math.min(rect.bottom, window.innerHeight) - y;
  if (width < 2 || height < 2) return null;
  const round = (value: number) => Math.round(value * 10) / 10;
  return { x: round(x), y: round(y), width: round(width), height: round(height) };
}

/**
 * Each tab has an independent Tauri child webview when running in Gajae Desktop.
 * Switching tabs hides the old child, retaining its cookies, native history and
 * current document. A normal web browser retains the iframe fallback.
 */
export default function InteractiveBrowser({ sessionId, initialUrl, launchId = 0, launchUrls, onClose }: { sessionId: string; initialUrl?: string; launchId?: number; launchUrls?: Array<string | undefined>; onClose: () => void }) {
  const native = hasNativeEmbeddedBrowser();
  const restored = useRef(native ? restoreNativeTabs(sessionId) : null);
  const prefix = useRef(restored.current?.prefix ?? sessionId + ':' + Math.random().toString(36).slice(2));
  const nextId = useRef(restored.current?.nextId ?? 1);
  const firstUrl = useRef(initialUrl ? destination(initialUrl) : 'about:blank');
  const firstId = prefix.current + ':0';
  const [tabs, setTabs] = useState<BrowserTab[]>(() => restored.current?.tabs ?? [makeTab(firstId, firstUrl.current)]);
  const [activeId, setActiveId] = useState(restored.current?.activeId ?? firstId);
  const [address, setAddress] = useState(() => {
    const selected = restored.current?.tabs.find(tab => tab.id === restored.current?.activeId);
    const restoredUrl = selected ? tabUrl(selected) : firstUrl.current;
    return restoredUrl === 'about:blank' ? '' : restoredUrl;
  });
  const [expanded, setExpanded] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const tabStrip = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const openedNative = useRef(new Set(restored.current?.openedIds ?? []));
  // Only restored views may already have a live document and history.
  // A submitted URL must navigate even when the native child already exists.
  const restoringNative = useRef(new Set(restored.current?.openedIds ?? []));
  const requestedNativeUrl = useRef(new Map<string, string>());
  const sentNativeBounds = useRef(new Map<string, string>());
  const visibleNative = useRef<string | null>(null);
  const restartOverlay = useRef(false);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const previousLaunchId = useRef(launchId);
  const processedLaunchUrls = useRef(launchUrls ? 1 : 0);
  const preservingForNavigation = useRef(false);

  const active = tabs.find(tab => tab.id === activeId) ?? tabs[0];
  const url = tabUrl(active);
  const blank = url === 'about:blank';

  const newTab = (value = 'about:blank') => {
    if (tabsRef.current.length >= 24) return;
    const id = prefix.current + ':' + nextId.current++;
    const next = makeTab(id, destination(value));
    setTabs(current => [...current, next]);
    setActiveId(id);
  };

  // A new palette/browser command opens a tab in the existing panel rather
  // than tearing down its live child webviews and navigation histories.
  useEffect(() => {
    if (launchUrls) {
      if (launchUrls.length <= processedLaunchUrls.current) return;
      const extra = launchUrls.slice(processedLaunchUrls.current);
      processedLaunchUrls.current = launchUrls.length;
      const available = Math.max(0, 24 - tabsRef.current.length);
      const added = extra.slice(0, available).map(value =>
        makeTab(prefix.current + ':' + nextId.current++, destination(value ?? '')));
      if (added.length) {
        setTabs(current => [...current, ...added].slice(0, 24));
        setActiveId(added[added.length - 1].id);
      }
      return;
    }
    if (launchId !== previousLaunchId.current) {
      previousLaunchId.current = launchId;
      const id = prefix.current + ':' + nextId.current++;
      setTabs(current => current.length < 24 ? [...current, makeTab(id, destination(initialUrl ?? ''))] : current);
      if (tabsRef.current.length < 24) setActiveId(id);
    }
  }, [initialUrl, launchId, launchUrls]);

  useEffect(() => { setAddress(blank ? '' : url); }, [activeId, blank, url]);

  const syncNative = useCallback(() => {
    if (!native) return;
    const selected = tabsRef.current.find(tab => tab.id === activeRef.current);
    if (!selected) return;
    const bounds = childBounds(viewport.current);
    const address = tabUrl(selected);
    if (restartOverlay.current || document.visibilityState === 'hidden' || !bounds || (address === 'about:blank' && !openedNative.current.has(selected.id))) {
      if (visibleNative.current) {
        sendNativeBrowserRequest(visibleNative.current, 'hide');
        visibleNative.current = null;
      }
      return;
    }
    const key = JSON.stringify(bounds);
    if (!openedNative.current.has(selected.id) || requestedNativeUrl.current.get(selected.id) !== address) {
      sendNativeBrowserRequest(selected.id, restoringNative.current.delete(selected.id) ? 'ensure' : 'open', { url: address, bounds });
      openedNative.current.add(selected.id);
      requestedNativeUrl.current.set(selected.id, address);
      sentNativeBounds.current.set(selected.id, key);
    } else if (sentNativeBounds.current.get(selected.id) !== key || visibleNative.current !== selected.id) {
      sendNativeBrowserRequest(selected.id, 'bounds', { bounds });
      sentNativeBounds.current.set(selected.id, key);
    }
    // The Rust controller hides the previously visible child whenever this
    // one is opened/shown, avoiding two quick custom-URL navigations.
    visibleNative.current = selected.id;
  }, [native]);

  useEffect(() => {
    if (!native) return;
    const onPageHide = () => { preservingForNavigation.current = true; };
    const onServerDraining = () => {
      restartOverlay.current = true;
      if (visibleNative.current) sendNativeBrowserRequest(visibleNative.current, 'hide');
      visibleNative.current = null;
    };
    const onServerReconnected = () => {
      restartOverlay.current = false;
      window.requestAnimationFrame(syncNative);
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('gaja-server-draining', onServerDraining);
    window.addEventListener('gaja-server-reconnected', onServerReconnected);
    const handleNative = (event: Event) => {
      const state = (event as CustomEvent<NativeBrowserEvent>).detail;
      if (!state || !state.id.startsWith(prefix.current + ':')) return;
      if (state.kind === 'popup') {
        // Native window.open requests are denied by Rust. An allowed HTTP(S)
        // destination is instead opened as another independently managed tab.
        if (!tabsRef.current.some(tab => tab.id === state.id)
            || typeof state.url !== 'string'
            || !/^https?:\/\//iu.test(state.url)
            || tabsRef.current.length >= 24) return;
        const id = prefix.current + ':' + nextId.current++;
        setTabs(current => current.length >= 24 ? current : [...current, makeTab(id, destination(state.url!))]);
        setActiveId(id);
        return;
      }
      if (state.url && (state.url === 'about:blank' || /^https?:\/\//iu.test(state.url))) {
        requestedNativeUrl.current.set(state.id, state.url);
      }
      setTabs(current => current.map(tab => {
        if (tab.id !== state.id) return tab;
        if (state.kind === 'error') return { ...tab, loading: false, error: state.title || 'Could not open this page.' };
        if (state.kind === 'title') return { ...tab, title: state.title || null };
        const withUrl = state.url && (state.url === 'about:blank' || /^https?:\/\//iu.test(state.url))
          ? withNavigation(tab, state.url)
          : tab;
        return { ...withUrl, loading: state.kind === 'loading', error: null };
      }));
    };
    window.addEventListener('gajae-native-browser-state', handleNative);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncNative) : null;
    if (viewport.current) observer?.observe(viewport.current);
    window.addEventListener('resize', syncNative);
    window.addEventListener('scroll', syncNative, true);
    document.addEventListener('visibilitychange', syncNative);
    syncNative();
    const createdChildren = openedNative.current;
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('gaja-server-draining', onServerDraining);
      window.removeEventListener('gaja-server-reconnected', onServerReconnected);
      observer?.disconnect();
      window.removeEventListener('gajae-native-browser-state', handleNative);
      window.removeEventListener('resize', syncNative);
      window.removeEventListener('scroll', syncNative, true);
      document.removeEventListener('visibilitychange', syncNative);
      if (!preservingForNavigation.current) {
        sendNativeBrowserRequest(activeRef.current, 'close-all');
        try { sessionStorage.removeItem(NATIVE_TABS_KEY); } catch { /* No session storage. */ }
      }
      createdChildren.clear();
      visibleNative.current = null;
    };
  }, [native, syncNative]);

  useEffect(() => {
    const selected = Array.from(tabStrip.current?.querySelectorAll<HTMLElement>('[data-browser-tab-id]') ?? [])
      .find(element => element.dataset.browserTabId === activeId);
    selected?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, tabs.length]);

  useEffect(() => {
    if (!native) return;
    try {
      const snapshot: NativeTabsSnapshot = {
        sessionId, prefix: prefix.current, nextId: nextId.current,
        tabs, activeId, openedIds: Array.from(openedNative.current),
      };
      sessionStorage.setItem(NATIVE_TABS_KEY, JSON.stringify(snapshot));
    } catch { /* Private browsing or a disabled quota must not break tabs. */ }
  }, [native, sessionId, tabs, activeId]);

  useEffect(() => { syncNative(); }, [activeId, tabs, expanded, syncNative]);

  const visit = (value: string) => {
    const target = destination(value);
    if (native) {
      restoringNative.current.delete(active.id);
      requestedNativeUrl.current.delete(active.id);
    }
    setTabs(current => current.map(tab => tab.id !== active.id ? tab : {
      ...tab, entries: [...tab.entries.slice(0, tab.index + 1), target],
      index: tab.index + 1, revision: tab.revision + 1,
      loading: target !== 'about:blank', error: null, title: null,
    }));
  };

  const move = (index: number) => {
    if (index < 0 || index >= active.entries.length) return;
    if (native && !blank && active.entries[index] !== 'about:blank') {
      sendNativeBrowserRequest(active.id, index < active.index ? 'back' : 'forward');
      setTabs(current => current.map(tab => tab.id === active.id ? { ...tab, loading: true } : tab));
      return;
    }
    if (native) {
      restoringNative.current.delete(active.id);
      requestedNativeUrl.current.delete(active.id);
    }
    setTabs(current => current.map(tab => tab.id === active.id ? {
      ...tab, index, revision: tab.revision + 1, loading: active.entries[index] !== 'about:blank', title: null,
    } : tab));
  };

  const reload = () => {
    if (blank) return;
    if (native) {
      if (active.error) {
        requestedNativeUrl.current.delete(active.id);
        setTabs(current => current.map(tab => tab.id === active.id ? { ...tab, error: null, loading: true } : tab));
        return;
      }
      sendNativeBrowserRequest(active.id, 'reload');
      setTabs(current => current.map(tab => tab.id === active.id ? { ...tab, loading: true } : tab));
      return;
    }
    setTabs(current => current.map(tab => tab.id === active.id ? { ...tab, revision: tab.revision + 1, loading: true } : tab));
  };

  const loaded = () => {
    let actual: string | undefined;
    try {
      const observed = frame.current?.contentWindow?.location.href;
      if (observed && /^https?:\/\//iu.test(observed)) actual = observed;
    } catch { /* A cross-origin frame has an inaccessible location. */ }
    setTabs(current => current.map(tab => {
      if (tab.id !== active.id) return tab;
      return { ...(actual ? withNavigation(tab, actual) : tab), loading: false };
    }));
  };

  const closeTab = (id: string) => {
    if (openedNative.current.delete(id)) sendNativeBrowserRequest(id, 'close');
    if (visibleNative.current === id) visibleNative.current = null;
    restoringNative.current.delete(id);
    requestedNativeUrl.current.delete(id);
    sentNativeBounds.current.delete(id);
    if (tabs.length === 1) { onClose(); return; }
    const index = tabs.findIndex(tab => tab.id === id);
    const remaining = tabs.filter(tab => tab.id !== id);
    setTabs(remaining);
    if (activeId === id) setActiveId(remaining[Math.max(0, index - 1)].id);
  };

  return <section aria-label="Interactive browser" className={expanded
    ? 'fixed inset-0 z-50 flex min-h-0 flex-col overflow-hidden bg-background'
    : 'flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-border/60 bg-background'}>
    <header className="shrink-0 border-b border-border/60 bg-muted/25">
      <div className="flex h-11 items-center gap-2 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-muted-foreground"><Globe2 className="size-3.5 shrink-0" aria-hidden /><span>Browser</span></div>
        <button type="button" aria-label={expanded ? 'Restore browser size' : 'Expand browser'} title={expanded ? 'Restore size' : 'Expand browser'} className={iconButton} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}</button>
        <button type="button" aria-label="Hide" title="Hide browser" className={iconButton} onClick={onClose}><PanelRightClose className="size-4" /></button>
      </div>
      <div className="flex min-w-0 items-center px-2 pb-1">
        <div ref={tabStrip} role="tablist" aria-label="Browser tabs" className="flex scrollbar-thin min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map(tab => <div key={tab.id} className={'flex h-9 min-w-28 max-w-48 shrink-0 items-center gap-1 rounded-md border px-2 text-xs ' + (tab.id === activeId ? 'border-border bg-background text-foreground shadow-sm' : 'border-transparent bg-muted/45 text-muted-foreground')}>
          <button type="button" role="tab" data-browser-tab-id={tab.id} aria-selected={tab.id === activeId} tabIndex={tab.id === activeId ? 0 : -1} onKeyDown={event => {
            const index = tabs.findIndex(item => item.id === tab.id);
            const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
            if (next < 0) return;
            event.preventDefault(); setActiveId(tabs[next].id);
            event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
          }} className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => setActiveId(tab.id)}>
            {tab.loading ? <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden /> : <Globe2 className="size-3.5 shrink-0" aria-hidden />}
            <span className="truncate" title={tabUrl(tab)}>{tabTitle(tab)}</span>
          </button>
          <button type="button" aria-label="Close tab" title="Close tab" className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => closeTab(tab.id)}><X className="size-3" /></button>
        </div>)}
        </div>
        <button type="button" aria-label="New tab" title="New tab" className={iconButton + ' ml-1'} disabled={tabs.length >= 24} onClick={() => newTab()}><Plus className="size-4" /></button>
      </div>
    </header>
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 bg-background px-2 py-2">
      <button type="button" aria-label="Back" title="Back" className={iconButton} disabled={active.index === 0} onClick={() => move(active.index - 1)}><ArrowLeft className="size-4" /></button>
      <button type="button" aria-label="Forward" title="Forward" className={iconButton} disabled={active.index === active.entries.length - 1} onClick={() => move(active.index + 1)}><ArrowRight className="size-4" /></button>
      <button type="button" aria-label="Reload" title="Reload" className={iconButton} disabled={blank} onClick={reload}><RotateCw className={'size-3.5' + (active.loading ? ' animate-spin' : '')} /></button>
      <form className="mx-1 flex min-w-32 flex-1 items-center gap-2 rounded-xl border border-border/50 bg-muted/45 px-2.5 focus-within:border-ring/50 focus-within:ring-2 focus-within:ring-ring/10" onSubmit={event => { event.preventDefault(); visit(address); }}>
        <Globe2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <input aria-label="Browser address" className="h-8 w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground" placeholder="Search or enter a URL" autoComplete="off" spellCheck={false} value={address} onFocus={event => event.currentTarget.select()} onChange={event => setAddress(event.target.value)} />
        <button type="submit" aria-label="Go" title="Go" className="shrink-0 rounded text-muted-foreground hover:text-foreground"><ArrowRight className="size-3.5" /></button>
      </form>
      {blank ? null : <a aria-label="Open website in new tab" title="Open in new tab (for sites that block embedding)" className={iconButton} href={url} onClick={native ? event => { event.preventDefault(); newTab(url); } : undefined} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-3.5" /></a>}
    </div>
    <div ref={viewport} className="relative min-h-0 flex-1 overflow-hidden bg-background">
      {active.loading && <div role="progressbar" aria-label="Loading page" className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-primary/60" />}
      {native ? <div aria-label="Native embedded webpage" className="absolute inset-0" /> : !blank && <iframe key={active.id + ':' + active.revision} ref={frame} title="Embedded webpage" src={url} className="absolute inset-0 block h-full w-full border-0 bg-background" referrerPolicy="strict-origin-when-cross-origin" onLoad={loaded} />}
      {active.error && <div role="alert" className="absolute inset-x-3 top-3 rounded-lg border border-destructive/40 bg-background p-3 text-xs text-destructive">{active.error}</div>}
    </div>
  </section>;
}
