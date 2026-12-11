import { CalendarClock, RotateCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';

type Schedule = {
  id: string;
  sessionId: string;
  prompt: string;
  model: string;
  mode: 'time' | 'quota' | 'idle';
  dueAt: number;
  intervalMs: number | null;
  state: 'scheduled' | 'running' | 'paused' | 'failed' | 'uncertain' | 'completed' | 'cancelled';
};

const visibleStates = new Set<Schedule['state']>(['scheduled', 'running', 'paused', 'failed', 'uncertain']);
const dateLabel = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function triggerLabel(schedule: Schedule): string {
  if (schedule.mode === 'quota') return 'When model quota resets';
  if (schedule.mode === 'idle') return 'When session is idle';
  return 'At ' + dateLabel(schedule.dueAt);
}

function repeatLabel(intervalMs: number | null): string | null {
  if (!intervalMs) return null;
  if (intervalMs === 3_600_000) return 'Repeats hourly';
  if (intervalMs === 86_400_000) return 'Repeats daily';
  if (intervalMs === 604_800_000) return 'Repeats weekly';
  return 'Repeats every ' + Math.round(intervalMs / 60_000) + ' min';
}

/** A read-only projection of persistent native schedules, not the immediate-send draft queue. */
export default function ScheduledMessageQueue({ sessionId, refreshKey = 0 }: { sessionId?: string; refreshKey?: number }) {
  const [items, setItems] = useState<Schedule[]>([]);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionId) { setItems([]); setError(''); return; }
    let active = true;
    const refresh = async () => {
      try {
        const tasks: Schedule[] = [];
        let after = '';
        // The native list is paginated by id (20/page) across all sessions.
        // Read enough pages to include existing schedules after a reload.
        for (let page = 0; page < 50; page++) {
          const response = await authenticatedFetch('/api/chat-schedules?after=' + encodeURIComponent(after));
          if (!response.ok) throw new Error('Could not load scheduled messages.');
          const body = await response.json() as { items: Schedule[]; next: string | null };
          tasks.push(...body.items);
          if (!body.next || body.next === after) break;
          after = body.next;
        }
        if (active) {
          setItems(tasks.filter(task => task.sessionId === sessionId && visibleStates.has(task.state)));
          setError('');
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Could not load scheduled messages.');
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 10_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [sessionId, refreshKey, revision]);

  async function control(task: Schedule, action: 'cancel' | 'resume') {
    setBusyId(task.id);
    setError('');
    try {
      if (action === 'resume' && task.state === 'uncertain'
        && !window.confirm('This message may already have been sent. Resume only after checking the session.')) return;
      const response = await authenticatedFetch('/api/chat-schedules/' + encodeURIComponent(task.id) + '/' + action, { method: 'POST' });
      if (!response.ok) throw new Error('Could not update scheduled message.');
      if (action === 'cancel') setItems(current => current.filter(item => item.id !== task.id));
      setRevision(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update scheduled message.');
    } finally { setBusyId(null); }
  }

  if (!sessionId || (!items.length && !error)) return null;
  return <div aria-label="Scheduled message queue" className="mx-auto mb-1.5 max-w-chat space-y-1.5">
    {items.map(task => <div key={task.id} className="settings-content-enter rounded-xl border border-dashed border-primary/25 bg-primary/4 px-3 py-2">
      <div className="flex items-start gap-2.5">
        <CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-primary/70" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium">
            <span className="tracking-wide text-primary/75 uppercase">{task.state === 'scheduled' ? 'Queued' : task.state === 'running' ? 'Sending' : task.state === 'uncertain' ? 'Needs review' : task.state}</span>
            <span className="text-muted-foreground">· {triggerLabel(task)}</span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-sm wrap-break-word text-foreground/90">{task.prompt}</p>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={task.model}>
            {task.model}
            {task.mode === 'quota' ? ' · Estimated reset: ' + dateLabel(task.dueAt) : ''}
            {repeatLabel(task.intervalMs) ? ' · ' + repeatLabel(task.intervalMs) : ''}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {['paused', 'failed', 'uncertain'].includes(task.state) && <button type="button" aria-label="Resume scheduled message" title="Resume scheduled message" disabled={busyId === task.id} onClick={() => { void control(task, 'resume'); }} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"><RotateCw className="size-3.5" /></button>}
          {task.state !== 'running' && <button type="button" aria-label="Cancel scheduled message" title="Cancel scheduled message" disabled={busyId === task.id} onClick={() => { void control(task, 'cancel'); }} className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"><X className="size-3.5" /></button>}
        </div>
      </div>
    </div>)}
    {error && <p role="alert" className="rounded-lg border border-destructive/30 px-3 py-2 text-xs text-destructive">{error}</p>}
  </div>;
}
