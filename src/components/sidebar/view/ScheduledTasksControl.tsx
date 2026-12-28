import { CalendarClock, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';
import { cn } from '../../../utils/cn';
import { pollWhileVisible } from '../../../utils/pollWhileVisible';

type Task = { id: string; sessionId: string; model: string; prompt: string; mode?: 'time' | 'quota' | 'idle'; dueAt: number; state: string; intervalMs: number | null; lastOutcome: string | null; attempt: number };

const stateBadgeClass = (state: string): string => {
  if (state === 'scheduled') return 'bg-primary/10 text-primary';
  if (state === 'paused' || state === 'uncertain') return 'bg-amber-500/10 text-amber-600 dark:text-amber-400';
  if (state === 'failed') return 'bg-destructive/10 text-destructive';
  return 'bg-muted text-muted-foreground';
};

const formatInterval = (intervalMs: number): string => {
  const hours = intervalMs / 3_600_000;
  if (hours === 1) return 'Repeats every hour';
  if (hours < 1) return `Repeats every ${Math.max(1, Math.round(intervalMs / 60_000))} min`;
  return `Repeats every ${Number(hours.toFixed(2))} hours`;
};

export default function ScheduledTasksControl() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Task[]>([]);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      const all: Task[] = [];
      let after = '';
      do {
        const response = await authenticatedFetch('/api/chat-schedules?after=' + encodeURIComponent(after));
        if (!response.ok) throw new Error('Scheduled tasks unavailable.');
        const body = await response.json() as { items: Task[]; next: string | null };
        all.push(...body.items);
        after = body.next ?? '';
      } while (after && all.length < 200);
      setItems(all.filter(task => task.mode !== 'idle'));
      setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load tasks.'); }
  }, []);
  useEffect(() => {
    if (!open) return;
    void reload();
    return pollWhileVisible(() => { void reload(); }, 10_000);
  }, [open, reload]);
  async function control(id: string, action: string) {
    try {
      const response = await authenticatedFetch('/api/chat-schedules/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
      if (!response.ok) throw new Error('Task action was refused.');
      await reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update task.'); }
  }
  async function remove(id: string) {
    try {
      const response = await authenticatedFetch('/api/chat-schedules/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!response.ok) throw new Error('Could not delete task.');
      setItems(current => current.filter(item => item.id !== id));
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not delete task.'); }
  }
  return <div className="mx-2 mb-2">
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium outline-hidden transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring',
        open ? 'bg-accent/50 text-foreground' : 'text-muted-foreground',
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <CalendarClock className="size-4 shrink-0" aria-hidden />
        <span className="truncate">Scheduled tasks</span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        {items.length > 0 && (
          <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground tabular-nums">
            {items.length}
          </span>
        )}
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </span>
    </button>
    {open && (
      <div className="mt-1.5 flex max-h-72 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-sm">
        <div className="space-y-2 overflow-y-auto overscroll-contain p-2 text-xs">
          {error && <p role="alert" className="rounded-lg bg-destructive/10 px-2.5 py-2 text-xs text-destructive">{error}</p>}
          {!items.length && !error && <p className="px-2 py-3 text-center text-xs text-muted-foreground">No scheduled tasks.</p>}
          {items.map(task => (
            <div key={task.id} className="space-y-1.5 rounded-lg border border-border/70 bg-background/60 p-2.5 transition-colors hover:border-border">
              <div className="flex items-start justify-between gap-2">
                <p style={{ overflowWrap: 'anywhere' }} className="line-clamp-2 font-medium text-foreground">{task.prompt}</p>
                <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium capitalize', stateBadgeClass(task.state))}>
                  {task.state}
                </span>
              </div>
              <div className="space-y-0.5 text-[11px] text-muted-foreground">
                {task.model ? <p style={{ overflowWrap: 'anywhere' }} className="truncate">{task.model}</p> : null}
                <p>{task.mode === 'quota' ? 'When model quota resets' : new Date(task.dueAt).toLocaleString()}</p>
                {task.intervalMs ? <p>{formatInterval(task.intervalMs)}</p> : null}
                {task.lastOutcome ? <p style={{ overflowWrap: 'anywhere' }}>Last: {task.lastOutcome}</p> : null}
              </div>
              {task.state !== 'running' && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-1.5">
                  {task.state === 'scheduled' && (
                    <button
                      type="button"
                      className="rounded-md bg-muted/60 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
                      onClick={() => { void control(task.id, 'pause'); }}
                    >
                      Pause
                    </button>
                  )}
                  {['paused', 'failed', 'uncertain'].includes(task.state) && (
                    <button
                      type="button"
                      className="rounded-md bg-muted/60 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
                      onClick={() => {
                        if (task.state !== 'uncertain' || window.confirm('This message may already have been sent. Resume only after checking the session.')) void control(task.id, 'resume');
                      }}
                    >
                      Resume
                    </button>
                  )}
                  {['scheduled', 'paused', 'failed', 'uncertain'].includes(task.state) && (
                    <button
                      type="button"
                      className="rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      onClick={() => { void control(task.id, 'cancel'); }}
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    className="ml-auto rounded-md px-2 py-1 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/10"
                    onClick={() => { void remove(task.id); }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    )}
  </div>;
}
