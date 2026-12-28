import { CalendarClock, Paperclip, Pencil, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';
import { pollWhileVisible } from '../../../utils/pollWhileVisible';
import { useResumeSignal } from '../../../hooks/useResumeSignal';
import { subscribeServerQueue } from '../utils/queuedMessageSync';

export type ScheduledAttachment = { name?: string; path: string; size?: number; mimeType?: string };

type Schedule = {
  id: string;
  sessionId: string;
  prompt: string;
  model: string;
  mode: 'time' | 'quota' | 'idle';
  dueAt: number;
  intervalMs: number | null;
  state: 'scheduled' | 'running' | 'paused' | 'failed' | 'uncertain' | 'completed' | 'cancelled';
  images?: ScheduledAttachment[];
};

const visibleStates = new Set<Schedule['state']>(['scheduled', 'running', 'paused', 'failed', 'uncertain']);
const isVisibleSchedule = (task: Schedule) => visibleStates.has(task.state) && !(task.mode === 'idle' && task.state === 'running');
const editableStates = new Set<Schedule['state']>(['scheduled', 'paused', 'failed', 'uncertain']);
/** Text longer than this is clamped until the user asks to see the rest. */
const clampThreshold = 160;
const isLong = (text: string) => text.length > clampThreshold || text.includes('\n');
const dateLabel = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function triggerLabel(schedule: Schedule): string {
  if (schedule.mode === 'quota') return 'When model quota resets';
  // The composer queues a follow-up as an idle trigger: the scheduler holds it
  // while the session is running and sends it when that turn ends.
  if (schedule.mode === 'idle') return 'After the current turn ends';
  return 'At ' + dateLabel(schedule.dueAt);
}

function repeatLabel(intervalMs: number | null): string | null {
  if (!intervalMs) return null;
  if (intervalMs === 3_600_000) return 'Repeats hourly';
  if (intervalMs === 86_400_000) return 'Repeats daily';
  if (intervalMs === 604_800_000) return 'Repeats weekly';
  return 'Repeats every ' + Math.round(intervalMs / 60_000) + ' min';
}

/** A projection of persistent native schedules and server-queued follow-ups. */
export default function ScheduledMessageQueue({
  sessionId,
  refreshKey = 0,
  isLoading = false,
  onEditQueuedMessage,
}: {
  sessionId?: string;
  refreshKey?: number;
  isLoading?: boolean;
  onEditQueuedMessage?: (item: { id: string; prompt: string; images?: ScheduledAttachment[] }) => void | Promise<void>;
}) {
  const [items, setItems] = useState<Schedule[]>([]);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<{ id: string; prompt: string } | null>(null);
  // The list returns a prompt preview only, so the full text is read on demand.
  const [fullPrompts, setFullPrompts] = useState<Record<string, string>>({});
  const wasLoading = useRef(isLoading);

  useEffect(() => {
    if (wasLoading.current !== isLoading) {
      setRevision(value => value + 1);
    }
    wasLoading.current = isLoading;
  }, [isLoading]);

  const hasRunning = items.some(task => task.state === 'running');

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
          setItems(tasks.filter(task => task.sessionId === sessionId && isVisibleSchedule(task)));
          setError('');
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Could not load scheduled messages.');
      }
    };
    void refresh();
    const pollMs = hasRunning ? 2_000 : 10_000;
    // The resume signal below already refreshes a page that becomes visible.
    const stopPolling = pollWhileVisible(() => { void refresh(); }, pollMs, { catchUp: false });
    return () => { active = false; stopPolling(); };
  }, [sessionId, refreshKey, revision, hasRunning]);

  useEffect(() => subscribeServerQueue((created) => {
    if (created && typeof created.id === 'string' && created.sessionId === sessionId && typeof created.prompt === 'string') {
      const next: Schedule = {
        id: created.id,
        sessionId: created.sessionId as string,
        prompt: created.prompt,
        model: typeof created.model === 'string' ? created.model : '',
        mode: created.mode === 'time' || created.mode === 'quota' || created.mode === 'idle' ? created.mode : 'idle',
        dueAt: typeof created.dueAt === 'number' ? created.dueAt : Date.now(),
        intervalMs: typeof created.intervalMs === 'number' ? created.intervalMs : null,
        state: created.state === 'running' || created.state === 'paused' || created.state === 'failed' || created.state === 'uncertain' || created.state === 'completed' || created.state === 'cancelled'
          ? created.state
          : 'scheduled',
        ...(Array.isArray(created.images) ? { images: created.images as ScheduledAttachment[] } : {}),
      };
      if (isVisibleSchedule(next)) {
        setItems(current => current.some(item => item.id === next.id)
          ? current.map(item => item.id === next.id ? next : item)
          : [...current, next]);
      }
    }
    setRevision(value => value + 1);
  }), [sessionId]);
  useResumeSignal(() => setRevision(value => value + 1));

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

  async function fetchScheduleDetail(id: string): Promise<{ prompt: string | null; images?: ScheduledAttachment[] }> {
    try {
      const response = await authenticatedFetch('/api/chat-schedules/' + encodeURIComponent(id));
      if (!response.ok) return { prompt: null };
      const body = await response.json() as { prompt?: unknown; images?: ScheduledAttachment[] };
      return {
        prompt: typeof body.prompt === 'string' ? body.prompt : null,
        images: Array.isArray(body.images) ? body.images : undefined,
      };
    } catch { return { prompt: null }; }
  }

  async function fetchPrompt(id: string): Promise<string | null> {
    return (await fetchScheduleDetail(id)).prompt;
  }

  async function startEdit(task: Schedule) {
    setBusyId(task.id);
    setError('');
    try {
      const detail = await fetchScheduleDetail(task.id);
      const prompt = detail.prompt ?? task.prompt;
      const images = detail.images ?? task.images;
      if (onEditQueuedMessage && task.mode === 'idle') {
        const response = await authenticatedFetch('/api/chat-schedules/' + encodeURIComponent(task.id) + '/cancel', { method: 'POST' });
        if (!response.ok) throw new Error('Could not move queued message back to composer.');
        setItems(current => current.filter(item => item.id !== task.id));
        setRevision(value => value + 1);
        await onEditQueuedMessage({ id: task.id, prompt, images });
        return;
      }
      setEditing({ id: task.id, prompt });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not edit queued message.');
    } finally {
      setBusyId(null);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    const prompt = editing.prompt.trim();
    if (!prompt) return;
    setBusyId(editing.id);
    setError('');
    try {
      const response = await authenticatedFetch('/api/chat-schedules/' + encodeURIComponent(editing.id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? 'Could not save the scheduled message.');
      }
      setItems(current => current.map(item => item.id === editing.id ? { ...item, prompt } : item));
      setEditing(null);
      setRevision(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the scheduled message.');
    } finally { setBusyId(null); }
  }

  const toggleExpanded = (id: string) => {
    const opening = !expanded.has(id);
    setExpanded(current => {
      const next = new Set(current);
      if (opening) next.add(id); else next.delete(id);
      return next;
    });
    if (opening && fullPrompts[id] === undefined) {
      void fetchPrompt(id).then(prompt => {
        if (prompt !== null) setFullPrompts(current => ({ ...current, [id]: prompt }));
      });
    }
  };

  if (!sessionId || (!items.length && !error)) return null;
  return <div aria-label="Scheduled message queue" className="mx-auto mb-1.5 max-w-chat space-y-1.5">
    {items.map(task => {
      const isEditing = editing?.id === task.id;
      const isExpanded = expanded.has(task.id);
      const fullPrompt = fullPrompts[task.id] ?? task.prompt;
      const canEdit = editableStates.has(task.state);
      return <div key={task.id} className="settings-content-enter rounded-xl border border-dashed border-primary/25 bg-primary/4 px-3 py-2">
        <div className="flex items-start gap-2.5">
          <CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-primary/70" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium">
              <span className="tracking-wide text-primary/75 uppercase">{task.state === 'scheduled' ? 'Queued' : task.state === 'running' ? 'Sending' : task.state === 'uncertain' ? 'Needs review' : task.state}</span>
              <span className="text-muted-foreground">· {triggerLabel(task)}</span>
            </div>
            {isEditing ? (
              <div className="mt-1.5 space-y-1.5">
                <textarea
                  aria-label="Edit scheduled message"
                  value={editing.prompt}
                  onChange={event => setEditing({ id: task.id, prompt: event.target.value })}
                  rows={Math.min(10, Math.max(3, editing.prompt.split('\n').length + 1))}
                  className="w-full resize-y rounded-lg border border-border/60 bg-background px-2 py-1.5 text-sm text-foreground focus:border-primary/50 focus:outline-none"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button type="button" onClick={() => setEditing(null)} disabled={busyId === task.id} className="rounded-md border border-border/60 px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40">Cancel</button>
                  <button type="button" onClick={() => { void saveEdit(); }} disabled={busyId === task.id || !editing.prompt.trim()} className="rounded-md bg-primary px-2 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40">Save</button>
                </div>
              </div>
            ) : (
              <>
                <p className={`mt-0.5 text-sm wrap-break-word text-foreground/90 ${isExpanded ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>{isExpanded ? fullPrompt : task.prompt}</p>
                {isLong(task.prompt) && <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => toggleExpanded(task.id)}
                  className="mt-0.5 text-[11px] font-medium text-primary/80 hover:text-primary hover:underline"
                >
                  {isExpanded ? 'See less' : 'See more'}
                </button>}
              </>
            )}
            {task.images && task.images.length > 0 && (
              <p className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                <Paperclip className="size-3 shrink-0" aria-hidden />
                <span>{task.images.length} {task.images.length === 1 ? 'attachment' : 'attachments'}</span>
              </p>
            )}
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={task.model}>
              {task.model}
              {task.mode === 'quota' ? ' · Estimated reset: ' + dateLabel(task.dueAt) : ''}
              {repeatLabel(task.intervalMs) ? ' · ' + repeatLabel(task.intervalMs) : ''}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {canEdit && !isEditing && <button type="button" aria-label="Edit scheduled message" title="Edit scheduled message" disabled={busyId === task.id} onClick={() => { void startEdit(task); }} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"><Pencil className="size-3.5" /></button>}
            {['paused', 'failed', 'uncertain'].includes(task.state) && <button type="button" aria-label="Resume scheduled message" title="Resume scheduled message" disabled={busyId === task.id} onClick={() => { void control(task, 'resume'); }} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"><RotateCw className="size-3.5" /></button>}
            {task.state !== 'running' && <button type="button" aria-label="Cancel scheduled message" title="Cancel scheduled message" disabled={busyId === task.id} onClick={() => { void control(task, 'cancel'); }} className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"><X className="size-3.5" /></button>}
          </div>
        </div>
      </div>;
    })}
    {error && <p role="alert" className="rounded-lg border border-destructive/30 px-3 py-2 text-xs text-destructive">{error}</p>}
  </div>;
}
