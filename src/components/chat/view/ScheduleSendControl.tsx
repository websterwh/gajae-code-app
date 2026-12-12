import { CalendarClock, Check, ChevronDown, Clock3, X } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useAnchoredPopup } from '../../../hooks/useAnchoredPopup';
import { authenticatedFetch } from '../../../utils/api';

type ScheduleMode = 'quota' | 'time';
const REPEATS = [
  { value: '0', label: 'Does not repeat' },
  { value: '3600000', label: 'Every hour' },
  { value: '86400000', label: 'Every day' },
  { value: '604800000', label: 'Every week' },
] as const;

type Props = {
  /** Omitted in a chat with no history yet; `resolveSessionId` creates one. */
  sessionId?: string;
  /** Allocates the session this schedule will run in. */
  resolveSessionId?: () => Promise<string | null>;
  model: string;
  effort: string;
  prompt: string;
  disabled?: boolean;
  /** Called only after the server has durably accepted the schedule. */
  onScheduled?: (prompt: string) => void;
};

/** Small, composer-anchored menu; the scheduler itself owns dispatch, never the chat queue. */
export default function ScheduleSendControl({ sessionId, resolveSessionId, model, effort, prompt, disabled, onScheduled }: Props) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ScheduleMode>('quota');
  const [when, setWhen] = useState('');
  const [repeat, setRepeat] = useState('0');
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const anchorRef = useRef<HTMLSpanElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const onScheduledRef = useRef(onScheduled);
  onScheduledRef.current = onScheduled;

  const close = useCallback(() => {
    setOpen(false);
    setRepeatOpen(false);
  }, []);
  const position = useAnchoredPopup({
    open, onClose: close, anchorRef, popupRef, width: 300, flipBelowUnder: 260,
  });
  const dueAt = when ? new Date(when).getTime() : NaN;
  const timeValid = Number.isSafeInteger(dueAt) && dueAt > Date.now();
  const canSchedule = !busy && !disabled && Boolean(prompt.trim()) && authorized
    && model.includes('/') && (mode !== 'time' || timeValid);

  async function save() {
    if (!canSchedule) return;
    const scheduledPrompt = prompt;
    setBusy(true);
    setError('');
    try {
      const targetSessionId = sessionId ?? await resolveSessionId?.();
      if (!targetSessionId) throw new Error('Could not start a session for this scheduled message.');
      const response = await authenticatedFetch('/api/chat-schedules', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: targetSessionId, model, effort, prompt: scheduledPrompt, mode, authorized: true,
          ...(mode === 'time' ? { dueAt, ...(repeat !== '0' ? { intervalMs: Number(repeat) } : {}) } : {}),
        }),
      });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Could not schedule message.');
      close();
      onScheduledRef.current?.(scheduledPrompt);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not schedule message.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <span ref={anchorRef} className="inline-flex shrink-0">
      <button
        type="button"
        title="Schedule send"
        aria-label="Schedule send"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => { setError(''); setOpen(value => !value); }}
        className="flex size-8 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:border-primary/30 hover:text-primary disabled:opacity-40"
      >
        <CalendarClock className="size-4" />
      </button>
    </span>
    {open && createPortal(
      <div
        ref={popupRef}
        role="dialog"
        aria-label="Schedule send"
        style={position}
        className="fixed z-100 w-75 max-w-[calc(100vw-16px)] space-y-3 overflow-y-auto rounded-2xl border border-border/70 bg-popover p-3 text-popover-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <CalendarClock className="size-4 text-primary" />
            <span>Schedule send</span>
          </div>
          <button type="button" aria-label="Close schedule" onClick={close} className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-4" /></button>
        </div>
        <p className="truncate text-[11px] text-muted-foreground" title={model}>{model} · {effort}</p>
        <div className="space-y-1" role="group" aria-label="Send when">
          <button
            type="button"
            aria-pressed={mode === 'quota'}
            onClick={() => { setMode('quota'); setRepeatOpen(false); setError(''); }}
            className={'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ' + (mode === 'quota' ? 'bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-accent')}
          >
            <CalendarClock className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 font-medium">When model quota resets</span>
            {mode === 'quota' && <Check className="size-3.5 shrink-0 text-primary" />}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'time'}
            onClick={() => { setMode('time'); setError(''); }}
            className={'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ' + (mode === 'time' ? 'bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-accent')}
          >
            <Clock3 className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 font-medium">At a specific time</span>
            {mode === 'time' && <Check className="size-3.5 shrink-0 text-primary" />}
          </button>
        </div>
        {mode === 'time' ? (
          <div className="space-y-2 border-t border-border/60 pt-3">
            <label className="block space-y-1 text-[11px] font-medium text-muted-foreground">
              <span>Send date and time</span>
              <input aria-label="Send date and time" type="datetime-local" value={when} onChange={event => setWhen(event.target.value)} className="w-full rounded-lg border border-border bg-background px-2 py-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            </label>
            <div className="relative">
              <button type="button" aria-label="Repeat" aria-expanded={repeatOpen} onClick={() => setRepeatOpen(value => !value)} className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-2 py-2 text-xs">
                <span>{REPEATS.find(option => option.value === repeat)?.label}</span><ChevronDown className="size-3.5 text-muted-foreground" />
              </button>
              {repeatOpen && <div role="listbox" aria-label="Repeat options" className="absolute inset-x-0 bottom-full z-10 mb-1 overflow-hidden rounded-lg border border-border bg-popover p-1 shadow-lg">
                {REPEATS.map(option => <button key={option.value} type="button" role="option" aria-selected={repeat === option.value} className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent" onClick={() => { setRepeat(option.value); setRepeatOpen(false); }}>{option.label}{repeat === option.value && <Check className="size-3.5 text-primary" />}</button>)}
              </div>}
            </div>
          </div>
        ) : <p className="px-1 text-[11px] leading-relaxed text-muted-foreground">Sends after this model's quota resets and its availability is confirmed.</p>}
        <label className="flex cursor-pointer items-start gap-2 border-t border-border/60 pt-3 text-[11px] leading-relaxed text-muted-foreground">
          <input type="checkbox" aria-label="Authorize unattended send" checked={authorized} onChange={event => setAuthorized(event.target.checked)} className="mt-0.5 accent-primary" />
          <span>Allow this message to run unattended using the session's current permissions.</span>
        </label>
        {!model.includes('/') && <p className="text-[11px] text-muted-foreground">Select an explicit provider/model first.</p>}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <button type="button" onClick={() => { void save(); }} disabled={!canSchedule} className="w-full rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40">
          {busy ? 'Scheduling…' : 'Queue message'}
        </button>
      </div>,
      document.body,
    )}
  </>;
}
