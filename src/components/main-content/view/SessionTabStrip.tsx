import { useEffect, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, Loader2, Pin, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useSessionTabs } from '../SessionTabsContext';
import { tabDropTarget } from '../sessionTabsModel';
import type { SessionStatus } from '../../../stores/sessionStatusModel';
import { showErrorToast } from '../../../stores/useToastStore';

const statusKeys: Record<Exclude<SessionStatus, 'idle'>, string> = {
  running: 'status.running', needs_input: 'status.needsInput', blocked: 'status.blocked', ready: 'status.ready',
};
function Status({ status }: { status: SessionStatus }) {
  const { t } = useTranslation('sidebar');
  if (status === 'idle') return null;
  const label = t(statusKeys[status]);
  return <span className="flex shrink-0 items-center" role="status" aria-label={label} title={label}>
    {status === 'running' ? <Loader2 className="size-3 animate-spin text-primary" /> :
      <span className={`size-2 rounded-full ${status === 'blocked' ? 'bg-destructive' : 'bg-primary'} ${status === 'needs_input' ? 'animate-pulse' : ''}`} />}
  </span>;
}

export default function SessionTabStrip() {
  const context = useSessionTabs();
  const { t } = useTranslation('sidebar');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ pointerId: number; pointerType: string; source: string; startX: number; startY: number; dragging: boolean; target: string | null; holdTimer: number | null; captureTarget: Element | null } | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<{ source: string; target: string | null } | null>(null);
  const moveRef = useRef(context?.move);
  moveRef.current = context?.move;
  const visible = context?.visible === true;
  useEffect(() => {
    const strip = stripRef.current;
    if (!visible || !strip) return;
    const scroll = (event: WheelEvent) => {
      if (event.ctrlKey || strip.scrollWidth <= strip.clientWidth) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      const pixels = delta * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? strip.clientWidth : 1);
      const before = strip.scrollLeft;
      strip.scrollLeft += pixels;
      if (strip.scrollLeft !== before) event.preventDefault();
    };
    strip.addEventListener('wheel', scroll, { passive: false });
    return () => strip.removeEventListener('wheel', scroll);
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const clearTimer = (current: { holdTimer: number | null } | null) => {
      if (current?.holdTimer !== null && current?.holdTimer !== undefined) {
        window.clearTimeout(current.holdTimer);
        current.holdTimer = null;
      }
    };
    const updateTarget = (current: NonNullable<typeof gesture.current>, clientX: number, clientY: number) => {
      const strip = stripRef.current;
      if (!strip) return;
      const bounds = strip.getBoundingClientRect();
      const inside = clientY >= bounds.top - 12 && clientY <= bounds.bottom + 12;
      if (inside && strip.scrollWidth > strip.clientWidth) {
        if (clientX < bounds.left + 24) strip.scrollLeft -= 16;
        else if (clientX > bounds.right - 24) strip.scrollLeft += 16;
      }
      const rows = Array.from(strip.querySelectorAll<HTMLElement>('[data-session-tab-id]')).map((node) => {
        const rect = node.getBoundingClientRect();
        return { id: node.dataset.sessionTabId!, midpoint: rect.left + rect.width / 2 };
      });
      current.target = inside ? tabDropTarget(rows, current.source, clientX) : null;
      setDrag((previous) => previous?.source === current.source && previous.target === current.target ? previous : { source: current.source, target: current.target });
    };
    const track = (event: PointerEvent) => {
      const current = gesture.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (!current.dragging) {
        if (current.pointerType === 'touch') {
          if (distance >= 12) {
            clearTimer(current);
            gesture.current = null;
          }
          return;
        }
        if (distance < 5) return;
      }
      clearTimer(current);
      if (!current.dragging) {
        current.dragging = true;
        try {
          (current.captureTarget as HTMLElement | null)?.setPointerCapture?.(current.pointerId);
        } catch { /* Synthetic events or detached nodes may not support pointer capture. */ }
      }
      suppressClick.current = true;
      if (event.cancelable) event.preventDefault();
      updateTarget(current, event.clientX, event.clientY);
    };
    const releaseCapture = (current: typeof gesture.current) => {
      if (!current?.captureTarget) return;
      try {
        (current.captureTarget as HTMLElement).releasePointerCapture?.(current.pointerId);
      } catch { /* Already released or unsupported. */ }
      current.captureTarget = null;
    };
    const finish = (event: PointerEvent) => {
      const current = gesture.current;
      if (!current || event.pointerId !== current.pointerId) return;
      clearTimer(current);
      releaseCapture(current);
      if (current.dragging) {
        updateTarget(current, event.clientX, event.clientY);
        if (current.target) moveRef.current?.(current.source, current.target);
      }
      gesture.current = null;
      setDrag(null);
    };
    const cancel = () => {
      clearTimer(gesture.current);
      releaseCapture(gesture.current);
      gesture.current = null;
      setDrag(null);
    };
    const cancelPointer = (event: PointerEvent) => {
      if (gesture.current && event.pointerId !== gesture.current.pointerId) return;
      cancel();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && gesture.current) cancel();
    };
    const preventScroll = (event: TouchEvent) => {
      if (gesture.current?.pointerType === 'touch' && gesture.current.dragging && event.cancelable) {
        event.preventDefault();
      }
    };
    window.addEventListener('pointermove', track);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancelPointer);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key);
    window.addEventListener('touchmove', preventScroll, { passive: false });
    return () => {
      window.removeEventListener('pointermove', track);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancelPointer);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key);
      window.removeEventListener('touchmove', preventScroll);
      clearTimer(gesture.current);
      releaseCapture(gesture.current);
      gesture.current = null;
      suppressClick.current = false;
      setDrag(null);
    };
  }, [visible]);
  const [showBackground, setShowBackground] = useState(false);
  useEffect(() => {
    if (!menu && !showBackground) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setMenu(null); setShowBackground(false); }
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [menu, showBackground]);
  if (!context?.visible) return null;
  const { tabs, activeId, background, style, select, close, pin, move, newSession, rename } = context;
  const startRename = (id: string, name: string) => {
    if (!savingRef.current) setEditing({ id, name });
  };
  const saveRename = async () => {
    if (!editing || savingRef.current || !editing.name.trim()) return;
    savingRef.current = true;
    setSaving(true);
    const { id, name } = editing;
    try {
      await rename(id, name);
      setEditing(null);
    } catch {
      showErrorToast(t('messages.renameSessionError', { defaultValue: 'Could not rename session.' }));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const closeTabs = (ids: string[]) => {
    if (editing && ids.includes(editing.id)) setEditing(null);
    close(ids);
  };
  const target = tabs.find((tab) => tab.id === menu?.id);
  const action = (fn: () => void) => { fn(); setMenu(null); };
  const menuClass = 'block w-full rounded px-3 py-2 text-left text-xs hover:bg-accent focus-visible:bg-accent';
  return <div className="relative flex min-w-0 flex-1 items-center gap-1">
    <div ref={stripRef} role="tablist" aria-label="Session tabs" style={drag ? { overflowX: 'hidden', touchAction: 'none' } : undefined} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
      {tabs.map((tab, index) => {
        const selected = tab.id === activeId;
        const currentEdit = editing?.id === tab.id ? editing : null;
        const dropSide = drag?.target === tab.id && drag.source !== tab.id
          ? (tabs.findIndex((entry) => entry.id === drag.source) < index ? 'right' : 'left')
          : null;
        return <div key={tab.id} data-session-tab-id={tab.id}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            if (!event.isPrimary) return;
            suppressClick.current = false;
            if (currentEdit || (event.target as Element).closest('button:not([role="tab"]), input, form')) return;
            if (gesture.current?.holdTimer !== null && gesture.current?.holdTimer !== undefined) {
              window.clearTimeout(gesture.current.holdTimer);
            }
            const next = {
              pointerId: event.pointerId,
              pointerType: event.pointerType || 'mouse',
              source: tab.id,
              startX: event.clientX,
              startY: event.clientY,
              dragging: false,
              target: null as string | null,
              holdTimer: null as number | null,
              captureTarget: event.currentTarget,
            };
            if (next.pointerType === 'touch') {
              next.holdTimer = window.setTimeout(() => {
                next.holdTimer = null;
                if (gesture.current !== next) return;
                next.dragging = true;
                suppressClick.current = true;
                try {
                  (next.captureTarget as HTMLElement | null)?.setPointerCapture?.(next.pointerId);
                } catch { /* Synthetic events or detached nodes may not support pointer capture. */ }
                setDrag({ source: next.source, target: next.target });
              }, 200);
            }
            gesture.current = next;
          }}
          style={{
            opacity: drag?.source === tab.id ? 0.5 : undefined,
            boxShadow: dropSide ? `inset ${dropSide === 'left' ? '2px' : '-2px'} 0 0 var(--color-primary)` : undefined,
            touchAction: drag?.source === tab.id ? 'none' : undefined,
          }}
          onAuxClick={(event) => { if (event.button === 1 && !currentEdit) { event.preventDefault(); closeTabs([tab.id]); } }}
          onContextMenu={(event) => { if (currentEdit || gesture.current?.dragging) { event.preventDefault(); return; } event.preventDefault(); setMenu({ id: tab.id, x: Math.min(event.clientX, window.innerWidth - 185), y: Math.min(event.clientY, window.innerHeight - 220) }); }}
          className={`group flex max-w-48 shrink-0 items-center gap-1 border border-transparent px-1.5 ${style === 'compact' ? 'h-10' : 'h-8'} ${style === 'browser' ? 'rounded-t-md' : 'rounded-md'} ${selected ? 'border-border bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50'} ${selected && style === 'browser' ? 'border-t-primary' : ''}`}>
          {currentEdit ? (
            <form className="flex w-40 min-w-0 items-center gap-1" onSubmit={(event) => { event.preventDefault(); void saveRename(); }}>
              <input autoFocus maxLength={500} aria-label={t('sessions.renameSession', { defaultValue: 'Rename session' })}
                value={currentEdit.name} disabled={saving}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setEditing({ ...currentEdit, name: event.target.value })}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Escape' && !savingRef.current) { event.preventDefault(); setEditing(null); }
                }}
                className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-xs" />
              <button type="submit" aria-label={t('tooltips.save', { defaultValue: 'Save' })} disabled={saving || !currentEdit.name.trim()}
                className="shrink-0 rounded p-1 hover:bg-accent"><Check className="size-3" /></button>
              <button type="button" aria-label={t('tooltips.cancel', { defaultValue: 'Cancel' })} disabled={saving}
                onClick={() => setEditing(null)} className="shrink-0 rounded p-1 hover:bg-accent"><X className="size-3" /></button>
            </form>
          ) : <>
          <button type="button" role="tab" aria-label={tab.title} aria-selected={selected} title={`${tab.title} — ${tab.project}`} onClick={(event) => {
              if (suppressClick.current && event.detail > 0) { event.preventDefault(); event.stopPropagation(); return; }
              if (!selected && event.detail < 2) select(tab.id);
            }}
            onDoubleClick={() => { if (!suppressClick.current) startRename(tab.id, tab.title); }}
            onKeyDown={(event) => {
              if (event.key === 'F2') {
                event.preventDefault();
                event.stopPropagation();
                startRename(tab.id, tab.title);
                return;
              }
              if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault();
                const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
                if (next) {
                  if (event.altKey) move(tab.id, next.id);
                  else select(next.id);
                }
              }
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({ id: tab.id, x: Math.min(rect.left, window.innerWidth - 185), y: Math.min(rect.bottom, window.innerHeight - 220) });
              }
            }}
            style={{ cursor: drag?.source === tab.id ? 'grabbing' : 'grab', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
            className="flex min-w-0 items-center gap-1.5 rounded py-1 text-xs focus-visible:outline-2 focus-visible:outline-primary">
            <Status status={tab.status} />{tab.id.startsWith('acp:') && <Bot className="size-3 shrink-0 text-muted-foreground" aria-label="ACP agent" />}{tab.pinned && <Pin className="size-3 shrink-0" />}
            <span className="flex min-w-0 flex-col text-left">
              <span className="truncate">{tab.title}</span>
              {style === 'compact' && tab.project && <span className="truncate text-[10px] leading-3 text-muted-foreground">{tab.project}</span>}
            </span>
          </button>
          <button type="button" title="Close tab (keep session running)" aria-label={`Close tab: ${tab.title}`}
            onClick={() => closeTabs([tab.id])} className="shrink-0 rounded p-1 hover:bg-accent hover:text-foreground"><X className="size-3" /></button>
          </>}
        </div>;
      })}
      {!activeId && <span className="shrink-0 rounded-md bg-muted px-2 py-1.5 text-xs text-foreground">New session</span>}
    </div>
    <button type="button" title="New session" aria-label="New session" onClick={newSession} className="shrink-0 rounded p-2 text-muted-foreground hover:bg-accent hover:text-foreground"><Plus className="size-4" /></button>
    {background.length > 0 && <div className="relative shrink-0">
      <button type="button" title="Background sessions" aria-label={`Background sessions: ${background.length}`} aria-expanded={showBackground} onClick={() => setShowBackground(!showBackground)}
        className="flex items-center gap-1 rounded p-2 text-xs text-muted-foreground hover:bg-accent"><Loader2 className="size-3 animate-spin text-primary" />{background.length}<ChevronDown className="size-3" /></button>
      {showBackground && <div className="absolute top-full right-0 z-40 max-h-64 w-56 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-lg">
        <div className="px-3 py-1 text-xs text-muted-foreground">Background sessions</div>
        {background.map((tab) => <button key={tab.id} type="button" className={menuClass} onClick={() => { select(tab.id); setShowBackground(false); }}><span className="flex items-center gap-2"><Status status={tab.status}/><span className="truncate">{tab.title}</span></span></button>)}
      </div>}
    </div>}
    {menu && target && <>
      <button type="button" aria-label="Dismiss tab menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setMenu(null)} onContextMenu={(event) => { event.preventDefault(); setMenu(null); }} />
      <div className="fixed z-50 w-44 rounded-md border border-border bg-popover p-1 shadow-lg" style={{ left: Math.max(4, menu.x), top: Math.max(4, menu.y) }}>
        <button type="button" className={menuClass} disabled={saving} onClick={() => action(() => startRename(target.id, target.title))}>{t('sessions.renameSession', { defaultValue: 'Rename session' })}</button>
        <button type="button" className={menuClass} onClick={() => action(() => pin(target.id))}>{target.pinned ? 'Unpin tab' : 'Pin tab'}</button>
        <button type="button" className={menuClass} onClick={() => action(() => closeTabs([target.id]))}>Close tab</button>
        <button type="button" className={menuClass} onClick={() => action(() => closeTabs(tabs.filter((tab) => tab.id !== target.id && !tab.pinned).map((tab) => tab.id)))}>Close other tabs</button>
        <button type="button" className={menuClass} onClick={() => action(() => closeTabs(tabs.map((tab) => tab.id)))}>Close all tabs</button>
      </div>
    </>}
  </div>;
}
