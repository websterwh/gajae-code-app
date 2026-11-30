import { CalendarClock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';

type Task = { id: string; sessionId: string; model: string; prompt: string; dueAt: number; state: string; intervalMs: number | null; lastOutcome: string | null; attempt: number };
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
      setItems(all);
      setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load tasks.'); }
  }, []);
  useEffect(() => {
    if (!open) return;
    void reload();
    const interval = setInterval(() => { void reload(); }, 10_000);
    return () => clearInterval(interval);
  }, [open, reload]);
  async function control(id: string, action: string) {
    try {
      const response = await authenticatedFetch('/api/chat-schedules/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
      if (!response.ok) throw new Error('Task action was refused.');
      await reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update task.'); }
  }
  return <div className="mx-2 mb-2">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent"><CalendarClock className="size-4" />Scheduled tasks</button>
    {open && <div className="max-h-72 space-y-2 overflow-auto rounded border border-border p-2 text-xs">
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!items.length && !error && <p>No scheduled tasks.</p>}
      {items.map(task => <div key={task.id} className="space-y-1 rounded border border-border p-2">
        <p style={{ overflowWrap: 'anywhere' }} className="line-clamp-2 font-medium">{task.prompt}</p>
        <p style={{ overflowWrap: 'anywhere' }} className="text-muted-foreground">{task.model}</p>
        <p>{task.state} · {new Date(task.dueAt).toLocaleString()}</p>
        {task.intervalMs && <p>Repeats every {task.intervalMs / 3_600_000} hours</p>}
        {task.lastOutcome && <p>Last: {task.lastOutcome}</p>}
        <div className="flex flex-wrap gap-2">
          {task.state === 'scheduled' && <button type="button" className="text-primary" onClick={() => { void control(task.id,'pause'); }}>Pause</button>}
          {['paused','failed','uncertain'].includes(task.state) && <button type="button" className="text-primary" onClick={() => {
            if (task.state !== 'uncertain' || window.confirm('This message may already have been sent. Resume only after checking the session.')) void control(task.id,'resume');
          }}>Resume</button>}
          {['scheduled','paused','failed','uncertain'].includes(task.state) && <button type="button" className="text-destructive" onClick={() => { void control(task.id,'cancel'); }}>Cancel</button>}
        </div>
      </div>)}
    </div>}
  </div>;
}
