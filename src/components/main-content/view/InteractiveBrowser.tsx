import { ArrowLeft, ArrowRight, ExternalLink, Globe2, Home, Loader2, Maximize2, Minimize2, PanelRightClose, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const iconButton = 'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30';

/** Google refuses to frame its ordinary homepage and search URLs. Its `igu=1`
 * variants currently omit that restriction; do not rewrite unrelated Google
 * products, since they have their own embedding and sign-in requirements. */
function embeddableGooglePage(value: string): string {
  const parsed = new URL(value);
  if (parsed.hostname !== 'google.com' && parsed.hostname !== 'www.google.com') return value;
  if (parsed.pathname === '/' || parsed.pathname === '/webhp') parsed.pathname = '/webhp';
  else if (parsed.pathname !== '/search') return value;
  parsed.protocol = 'https:';
  parsed.hostname = 'www.google.com';
  parsed.searchParams.set('igu', '1');
  return parsed.href;
}

/** An iframe can only navigate to normal webpages. Never hand it a typed script or local-file URL. */
function destination(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'about:blank') return 'about:blank';
  if (/^https?:\/\//iu.test(trimmed)) {
    try { return embeddableGooglePage(new URL(trimmed).href); } catch { /* Treat malformed URLs as searches. */ }
  } else if (!/^[a-z][a-z\d+.-]*:/iu.test(trimmed) && !/\s/u.test(trimmed) && (trimmed.includes('.') || /^localhost(?::|$)/iu.test(trimmed))) {
    const local = /^(?:localhost|127\.0\.0\.1)(?::|\/|$)/iu.test(trimmed);
    try { return embeddableGooglePage(new URL((local ? 'http://' : 'https://') + trimmed).href); } catch { /* Search instead. */ }
  }
  // Bing currently serves real search results inside frames. Google sometimes
  // redirects even its `igu=1` search variant to an unembeddable challenge.
  return 'https://www.bing.com/search?q=' + encodeURIComponent(trimmed);
}

type Navigation = { entries: string[]; index: number; revision: number };

/** The panel embeds live web content in the viewer's browser rather than transmitting screenshots.
 * Websites that send X-Frame-Options or frame-ancestors may require opening a separate tab. */
export default function InteractiveBrowser({ initialUrl, onClose }: { sessionId: string; initialUrl?: string; onClose: () => void }) {
  const firstUrl = useRef(initialUrl ? destination(initialUrl) : 'about:blank');
  const [navigation, setNavigation] = useState<Navigation>(() => ({ entries: [firstUrl.current], index: 0, revision: 0 }));
  const url = navigation.entries[navigation.index];
  const blank = url === 'about:blank';
  const [address, setAddress] = useState(blank ? '' : url);
  const [loading, setLoading] = useState(!blank);
  const [expanded, setExpanded] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => { setAddress(blank ? '' : url); }, [blank, url]);

  const visit = (next: string) => {
    const target = destination(next);
    setLoading(target !== 'about:blank');
    setNavigation(current => ({ entries: [...current.entries.slice(0, current.index + 1), target], index: current.index + 1, revision: current.revision + 1 }));
  };
  const move = (index: number) => {
    if (index < 0 || index >= navigation.entries.length) return;
    setLoading(navigation.entries[index] !== 'about:blank');
    setNavigation(current => ({ ...current, index, revision: current.revision + 1 }));
  };
  const reload = () => {
    if (blank) return;
    setLoading(true);
    setNavigation(current => ({ ...current, revision: current.revision + 1 }));
  };
  const loaded = () => {
    setLoading(false);
    // Same-origin documents may report their URL. Cross-origin locations are
    // intentionally inaccessible; do not circumvent browser isolation.
    try {
      const actual = frame.current?.contentWindow?.location.href;
      if (actual && actual !== 'about:blank' && /^https?:\/\//iu.test(actual) && actual !== url) {
        setNavigation(current => ({ entries: [...current.entries.slice(0, current.index + 1), actual], index: current.index + 1, revision: current.revision }));
      }
    } catch { /* Expected for normal cross-origin pages. */ }
  };
  const title = blank ? 'New tab' : (() => { try { return new URL(url).hostname; } catch { return 'Browser'; } })();

  return <section aria-label="Interactive browser" className={expanded
    ? 'fixed inset-0 z-50 flex min-h-0 flex-col overflow-hidden bg-background'
    : 'flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-border/60 bg-background'}>
    <header className="shrink-0 border-b border-border/60 bg-muted/25">
      <div className="flex h-11 items-center gap-2 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-muted-foreground"><Globe2 className="size-3.5 shrink-0" aria-hidden /><span>Browser</span></div>
        <button type="button" aria-label={expanded ? 'Restore browser size' : 'Expand browser'} title={expanded ? 'Restore size' : 'Expand browser'} className={iconButton} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}</button>
        <button type="button" aria-label="Hide" title="Hide browser" className={iconButton} onClick={onClose}><PanelRightClose className="size-4" /></button>
      </div>
      <div className="mx-3 flex h-9 max-w-60 items-center gap-2 rounded-t-xl border border-b-0 border-border/60 bg-background px-3 text-xs">
        {loading ? <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden /> : <Globe2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 flex-1 truncate" title={url}>{title}</span>
        <button type="button" aria-label="Close tab" title="Close tab" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onClose}><X className="size-3" /></button>
      </div>
    </header>
    <div className="flex shrink-0 items-center gap-0.5 border-b border-border/60 bg-background px-2 py-2">
      <button type="button" aria-label="Back" title="Back" className={iconButton} disabled={navigation.index === 0} onClick={() => move(navigation.index - 1)}><ArrowLeft className="size-4" /></button>
      <button type="button" aria-label="Forward" title="Forward" className={iconButton} disabled={navigation.index === navigation.entries.length - 1} onClick={() => move(navigation.index + 1)}><ArrowRight className="size-4" /></button>
      <button type="button" aria-label="Reload" title="Reload" className={iconButton} disabled={blank} onClick={reload}><RotateCw className={'size-3.5' + (loading ? ' animate-spin' : '')} /></button>
      <form className="mx-1 flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-border/50 bg-muted/45 px-2.5 focus-within:border-ring/50 focus-within:ring-2 focus-within:ring-ring/10" onSubmit={event => { event.preventDefault(); visit(address); }}>
        <Globe2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <input aria-label="Browser address" className="h-8 w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground" placeholder="Search or enter a URL" autoComplete="off" spellCheck={false} value={address} onFocus={event => event.currentTarget.select()} onChange={event => setAddress(event.target.value)} />
        <button type="submit" aria-label="Go" title="Go" className="shrink-0 rounded text-muted-foreground hover:text-foreground"><ArrowRight className="size-3.5" /></button>
      </form>
      <button type="button" aria-label="New tab page" title="New tab page" className={iconButton} onClick={() => visit('about:blank')}><Home className="size-3.5" /></button>
      {blank ? <span className="size-8 shrink-0" /> : <a aria-label="Open website in new tab" title="Open in new tab (for sites that block embedding)" className={iconButton} href={url} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-3.5" /></a>}
    </div>
    <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
      {loading && <div role="progressbar" aria-label="Loading page" className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-primary/60" />}
      {!blank && <iframe key={navigation.revision} ref={frame} title="Embedded webpage" src={url} className="absolute inset-0 block h-full w-full border-0 bg-background" referrerPolicy="strict-origin-when-cross-origin" onLoad={loaded} />}
    </div>
  </section>;
}
