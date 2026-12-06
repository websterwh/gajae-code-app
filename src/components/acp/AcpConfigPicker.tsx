import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

import { useAnchoredPopup } from '../../hooks/useAnchoredPopup';
import { COMPOSER_PICKER_TRIGGER_CLASS } from '../chat/view/ModelAndReasoningPicker';

export default function AcpConfigPicker({ label, value, options, disabled, onSelect }: {
  label: string; value: string; options: { value: string; label: string }[];
  disabled?: boolean; onSelect: (value: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const anchor = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const position = useAnchoredPopup({ open, onClose: () => setOpen(false), anchorRef: anchor, popupRef: popup, width: 240, flipBelowUnder: 240 });
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  return <div ref={anchor} className="relative w-fit max-w-full shrink-0">
    <button type="button" aria-label={label} aria-haspopup="listbox" aria-expanded={open} disabled={disabled || saving || !options.length} className={COMPOSER_PICKER_TRIGGER_CLASS} onClick={() => { setError(''); setOpen(current => !current); }}>
      <span className="min-w-0 truncate">{options.find(option => option.value === value)?.label ?? value}</span>
      <ChevronDown className={`size-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
    </button>
    {open && createPortal(<div ref={popup} className="fixed z-80 w-60 overflow-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl" style={position}>
      <p className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</p>
      <div role="listbox" aria-label={label}>{options.map(option => <button key={option.value} type="button" role="option" aria-selected={option.value === value} disabled={saving} className={`flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-accent ${option.value === value ? 'bg-accent/70' : ''}`} onClick={async () => {
        if (saving) return;
        setSaving(true); setError('');
        try { await onSelect(option.value); setOpen(false); }
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not change agent setting.'); }
        finally { setSaving(false); }
      }}><span className="min-w-0 flex-1 truncate">{option.label}</span>{option.value === value && <Check className="size-3.5 shrink-0 text-primary" />}</button>)}</div>
      {error && <p role="alert" className="px-2.5 py-1 text-xs text-destructive">{error}</p>}
    </div>, document.body)}
  </div>;
}
