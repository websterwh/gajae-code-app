import { CalendarClock } from 'lucide-react';
import { useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';

export default function ScheduleSendControl({ sessionId, model, effort, prompt, disabled }: { sessionId: string; model: string; effort: string; prompt: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'time' | 'quota' | 'idle'>('time');
  const [when, setWhen] = useState('');
  const [repeat, setRepeat] = useState('0');
  const [authorized, setAuthorized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function save() {
    setBusy(true);
    setMessage('');
    try {
      const response = await authenticatedFetch('/api/chat-schedules', { method: 'POST', body: JSON.stringify({
        sessionId, model, effort, prompt, mode, authorized,
        ...(mode === 'time' ? { dueAt: new Date(when).getTime(), ...(repeat !== '0' ? { intervalMs: Number(repeat) } : {}) } : {}),
      }) });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Could not schedule message.');
      setMessage('Scheduled. Your draft was kept; clear it if you do not want to send it manually.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not schedule message.'); }
    finally { setBusy(false); }
  }

  return <div className="relative">
    <button type="button" title="Schedule send" aria-label="Schedule send" disabled={disabled} onClick={() => { setOpen(!open); setMessage(''); }} className="flex size-8 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-primary disabled:opacity-40"><CalendarClock className="size-4" /></button>
    {open && <div role="dialog" aria-label="Schedule send" className="absolute right-0 bottom-full z-50 mb-2 w-72 space-y-3 rounded-lg border border-border bg-popover p-3 text-sm shadow-lg">
      <div className="flex items-center justify-between font-medium">Schedule send<button type="button" onClick={() => setOpen(false)} aria-label="Close schedule">×</button></div>
      <p style={{ overflowWrap: 'anywhere' }} className="text-xs text-muted-foreground">{model} · {effort}</p>
      <label className="block">When<select className="mt-1 w-full rounded border border-border bg-background p-2" value={mode} onChange={event => setMode(event.target.value as typeof mode)}><option value="time">Date and time</option><option value="quota">When this model’s quota resets</option><option value="idle">When session is idle</option></select></label>
      {mode === 'time' && <>
        <input aria-label="Send date and time" type="datetime-local" className="w-full rounded border border-border bg-background p-2" value={when} onChange={event => setWhen(event.target.value)} />
        <label className="block">Repeat<select className="mt-1 w-full rounded border border-border bg-background p-2" value={repeat} onChange={event => setRepeat(event.target.value)}><option value="0">Never</option><option value="3600000">Every hour</option><option value="86400000">Every 24 hours</option><option value="604800000">Every 7 days</option></select></label>
      </>}
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={authorized} onChange={event => setAuthorized(event.target.checked)} />I authorize this message to run unattended with the session's current permissions and provider policy.</label>
      {message && <p role="status" className="text-xs">{message}</p>}
      <button type="button" disabled={busy || !authorized || disabled || (mode === 'time' && !when) || !model.includes('/')} onClick={() => { void save(); }} className="w-full rounded bg-primary p-2 text-primary-foreground disabled:opacity-50">{busy ? 'Scheduling…' : 'Schedule'}</button>
      {!model.includes('/') && <p className="text-xs text-muted-foreground">Select an explicit provider/model rather than a preset.</p>}
    </div>}
  </div>;
}
