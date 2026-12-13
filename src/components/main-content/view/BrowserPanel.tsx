import { useAgentSidebarResize } from '../../agent-sidebar/hooks/useAgentSidebarResize';

import InteractiveBrowser from './InteractiveBrowser';

export default function BrowserPanel({ isMobile, ...browser }: { isMobile: boolean; sessionId: string; initialUrl?: string; launchId?: number; launchUrls?: Array<string | undefined>; onClose: () => void }) {
  const resize = useAgentSidebarResize<HTMLDivElement>(isMobile, { key: 'interactive-browser-width', initial: 560, min: 260, max: 1000, reserveSelector: ':scope > aside' });
  // Keep the native child webview out of the resize hit target. A Tauri child
  // view is a separate native surface and can otherwise cover the DOM handle.
  return <div ref={resize.ref} style={isMobile ? undefined : { width: resize.width }} className={isMobile ? 'absolute inset-0 z-40 min-w-0 bg-background' : 'relative min-h-0 min-w-0 shrink-0 bg-background pl-2'}>
    <InteractiveBrowser {...browser} />
    {!isMobile && <div role="separator" aria-label="Resize browser" aria-orientation="vertical" aria-valuemin={resize.min} aria-valuemax={resize.max} aria-valuenow={resize.width} tabIndex={0}
      className="absolute inset-y-0 left-0 z-40 w-2 cursor-col-resize touch-none outline-hidden hover:bg-primary/25 focus-visible:bg-primary/25"
      onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId); resize.start(event.pointerId, event.clientX); }}
      onPointerMove={event => resize.move(event.pointerId, event.clientX)}
      onPointerUp={event => resize.finish(event.pointerId)} onPointerCancel={event => resize.finish(event.pointerId)} onLostPointerCapture={event => resize.finish(event.pointerId)}
      onDoubleClick={resize.reset}
      onKeyDown={event => { const step = event.shiftKey ? 40 : 10; const next = event.key === 'ArrowLeft' ? resize.width + step : event.key === 'ArrowRight' ? resize.width - step : event.key === 'Home' ? resize.min : event.key === 'End' ? resize.max : null; if (next !== null) { event.preventDefault(); resize.update(next); } }} />}
  </div>;
}
