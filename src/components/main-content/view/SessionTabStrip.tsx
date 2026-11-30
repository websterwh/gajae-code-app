import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Pin, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useSessionTabs } from '../SessionTabsContext';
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
    {status === 'running' ? <Loader2 className="size-3 animate-spin text-muted-foreground" /> :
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
  const [drag, setDrag] = useState<string | null>(null);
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
    <div role="tablist" aria-label="Session tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
      {tabs.map((tab, index) => {
        const selected = tab.id === activeId;
        const currentEdit = editing?.id === tab.id ? editing : null;
        return <div key={tab.id} draggable={!currentEdit} onDragStart={(event) => { setDrag(tab.id); event.dataTransfer.setData('text/plain', tab.id); event.dataTransfer.effectAllowed = 'move'; }}
          onDragEnd={() => setDrag(null)} onDragOver={(event) => { if (drag) event.preventDefault(); }}
          onDrop={(event) => { if (drag) { event.preventDefault(); move(drag, tab.id); setDrag(null); } }}
          onAuxClick={(event) => { if (event.button === 1 && !currentEdit) { event.preventDefault(); closeTabs([tab.id]); } }}
          onContextMenu={(event) => { if (currentEdit) return; event.preventDefault(); setMenu({ id: tab.id, x: Math.min(event.clientX, window.innerWidth - 185), y: Math.min(event.clientY, window.innerHeight - 220) }); }}
          className={`group flex h-8 max-w-48 shrink-0 items-center gap-1 border border-transparent px-1.5 ${style === 'browser' ? 'rounded-t-md' : 'rounded-md'} ${selected ? 'border-border bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50'} ${selected && style === 'browser' ? 'border-t-primary' : ''}`}>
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
          <button type="button" role="tab" aria-selected={selected} title={`${tab.title} — ${tab.project}`} onClick={(event) => { if (!selected && event.detail < 2) select(tab.id); }}
            onDoubleClick={() => startRename(tab.id, tab.title)}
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
                if (next) select(next.id);
              }
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({ id: tab.id, x: Math.min(rect.left, window.innerWidth - 185), y: Math.min(rect.bottom, window.innerHeight - 220) });
              }
            }}
            className="flex min-w-0 items-center gap-1.5 rounded py-1 text-xs focus-visible:outline-2 focus-visible:outline-primary">
            <Status status={tab.status} />{tab.pinned && <Pin className="size-3 shrink-0" />}
            <span className="truncate">{tab.title}</span>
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
        className="flex items-center gap-1 rounded p-2 text-xs text-muted-foreground hover:bg-accent"><Loader2 className="size-3 animate-spin" />{background.length}<ChevronDown className="size-3" /></button>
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
