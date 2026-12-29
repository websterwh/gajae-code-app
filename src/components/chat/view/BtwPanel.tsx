import { useCallback, useEffect, useRef, useState } from 'react';
import { XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '../../../utils/api';
import { Shimmer } from '../../../shared/view/ui';

import { Markdown } from './Markdown';

const WIDTH_KEY = 'btw-panel-width';
const DEFAULT_WIDTH = 448;
const MIN_WIDTH = 280;
const MAX_WIDTH = 960;

function viewportMaxWidth() {
  return typeof window === 'undefined' ? MAX_WIDTH : Math.max(1, Math.min(MAX_WIDTH, window.innerWidth));
}

function clampWidth(value: number, maximum = MAX_WIDTH) {
  return Math.round(Math.max(Math.min(MIN_WIDTH, maximum), Math.min(maximum, value)));
}

function readWidth() {
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(saved) && saved > 0) return clampWidth(saved);
  } catch { /* optional persistence */ }
  return DEFAULT_WIDTH;
}

function saveWidth(value: number) {
  try { localStorage.setItem(WIDTH_KEY, String(value)); } catch { /* optional persistence */ }
}

export type BtwExchange = { question: string; answer: string };

interface BtwPanelProps {
  question: string;
  sessionId: string | null;
  onClose: () => void;
  /** Hands completed exchanges to the main session; false keeps this panel open. */
  onHandoff: (exchanges: BtwExchange[]) => boolean;
}

type BtwStreamEvent =
  | { type: 'delta'; text?: unknown }
  | { type: 'done'; text?: unknown }
  | { type: 'error'; message?: unknown };

/**
 * CLI `/btw`: a temporary side chat over the current conversation.
 *
 * The main transcript is never a participant here. Each question is its own
 * server run using the runtime's ephemeral turn, and completed exchanges stay
 * in this component until the drawer closes. Esc closes and discards it, as
 * the TUI panel does.
 */
export default function BtwPanel({ question, sessionId, onClose, onHandoff }: BtwPanelProps) {
  const { t } = useTranslation('chat');
  const [exchanges, setExchanges] = useState<BtwExchange[]>([]);
  const [asked, setAsked] = useState(question);
  const [answer, setAnswer] = useState('');
  const [followUp, setFollowUp] = useState('');
  const [error, setError] = useState('');
  const [thinking, setThinking] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const started = useRef(false);
  const [preferredWidth, setPreferredWidth] = useState(readWidth);
  const [maxWidth, setMaxWidth] = useState(viewportMaxWidth);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointer: number; x: number; width: number; latest: number } | null>(null);
  const width = clampWidth(preferredWidth, maxWidth);

  useEffect(() => {
    const resize = () => setMaxWidth(viewportMaxWidth());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  const updateWidth = (value: number) => {
    const next = clampWidth(value, maxWidth);
    setPreferredWidth(next);
    saveWidth(next);
  };

  const finishResize = (pointer: number) => {
    if (drag.current?.pointer !== pointer) return;
    saveWidth(drag.current.latest);
    drag.current = null;
    setDragging(false);
  };

  const close = useCallback(() => {
    abortRef.current?.abort();
    onClose();
  }, [onClose]);

  const sendQuestion = async (text: string, history: BtwExchange[]) => {
    if (!sessionId) {
      setError(t('btw.error', { defaultValue: 'Side chat failed.' }));
      return;
    }
    setAsked(text);
    setAnswer('');
    setError('');
    setThinking(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let streamed = '';
    try {
      const response = await authenticatedFetch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/btw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text, exchanges: history }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => null) as { error?: unknown; message?: unknown } | null;
        const value = payload?.error ?? payload?.message;
        const message = typeof value === 'string'
          ? value
          : value && typeof value === 'object' && 'message' in value && typeof value.message === 'string'
            ? value.message
            : `Request failed (${response.status})`;
        throw new Error(message);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finished = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block.split('\n').find((line) => line.startsWith('data:'));
          if (data) {
            const event = JSON.parse(data.slice(5).trim()) as BtwStreamEvent;
            if (event.type === 'delta' && typeof event.text === 'string') {
              streamed += event.text;
              setAnswer(streamed);
            } else if (event.type === 'done') {
              const finalText = typeof event.text === 'string' ? event.text : streamed;
              finished = true;
              setExchanges([...history, { question: text, answer: finalText }]);
              setAnswer('');
            } else if (event.type === 'error') {
              finished = true;
              throw new Error(typeof event.message === 'string' ? event.message : t('btw.error', { defaultValue: 'Side chat failed.' }));
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
      if (!finished) throw new Error(t('btw.error', { defaultValue: 'Side chat failed.' }));
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : t('btw.error', { defaultValue: 'Side chat failed.' }));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setThinking(false);
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void sendQuestion(question, []);
    // The drawer is mounted for one side chat; the first question is its start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [close]);

  const currentVisible = thinking || answer.length > 0 || error.length > 0;

  return (
    <aside
      data-swipe-ignore
      aria-label={t('btw.title', { defaultValue: 'Side chat' })}
      className={`fixed inset-y-0 right-0 z-50 flex max-w-full flex-col border-l border-border bg-background shadow-2xl ${dragging ? 'select-none' : ''}`}
      style={{ width }}
    >
      <div
        role="separator"
        aria-label={t('btw.resize', { defaultValue: 'Resize side chat' })}
        aria-orientation="vertical"
        aria-valuemin={Math.min(MIN_WIDTH, maxWidth)}
        aria-valuemax={maxWidth}
        aria-valuenow={width}
        tabIndex={0}
        className={`absolute inset-y-0 left-0 z-20 w-2 cursor-col-resize touch-none outline-hidden after:absolute after:inset-y-0 after:left-0 after:w-0.5 after:content-[''] hover:after:bg-primary/60 focus-visible:after:bg-primary ${dragging ? 'after:bg-primary' : ''}`}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          drag.current = { pointer: event.pointerId, x: event.clientX, width, latest: width };
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || current.pointer !== event.pointerId) return;
          current.latest = clampWidth(current.width + current.x - event.clientX, maxWidth);
          setPreferredWidth(current.latest);
        }}
        onPointerUp={(event) => finishResize(event.pointerId)}
        onPointerCancel={(event) => finishResize(event.pointerId)}
        onLostPointerCapture={(event) => finishResize(event.pointerId)}
        onDoubleClick={() => updateWidth(DEFAULT_WIDTH)}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 40 : 10;
          const next = event.key === 'ArrowLeft' ? width + step : event.key === 'ArrowRight' ? width - step : event.key === 'Home' ? MIN_WIDTH : event.key === 'End' ? maxWidth : null;
          if (next === null) return;
          event.preventDefault();
          updateWidth(next);
        }}
      />
      <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{t('btw.title', { defaultValue: 'Side chat' })}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t('btw.hint', { defaultValue: 'Ask about this conversation without changing it.' })}
          </p>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label={t('btw.close', { defaultValue: 'Close side chat' })}
          title={t('btw.close', { defaultValue: 'Close side chat' })}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <XIcon className="h-4 w-4" aria-hidden />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {exchanges.map((exchange, index) => (
          <div key={`${index}:${exchange.question}`} className="space-y-2">
            <p className="ml-6 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">{exchange.question}</p>
            <Markdown className="prose prose-sm max-w-none dark:prose-invert [&_pre]:max-w-none [&_table]:max-w-none">
              {exchange.answer}
            </Markdown>
          </div>
        ))}
        {currentVisible && (
          <div className="space-y-2">
            <p className="ml-6 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">{asked}</p>
            {answer.length > 0 && (
              <Markdown className="prose prose-sm max-w-none dark:prose-invert [&_pre]:max-w-none [&_table]:max-w-none">
                {answer}
              </Markdown>
            )}
            {thinking && answer.length === 0 && (
              <div role="status" className="flex items-center gap-2 py-0.5 text-xs text-muted-foreground">
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                <Shimmer className="font-medium">{t('btw.thinking', { defaultValue: 'Thinking…' })}</Shimmer>
              </div>
            )}
            {error.length > 0 && (
              <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        )}
      </div>

      <form
        className="border-t border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          const text = followUp.trim();
          if (!text || thinking) return;
          setFollowUp('');
          void sendQuestion(text, exchanges);
        }}
      >
        <textarea
          value={followUp}
          onChange={(event) => setFollowUp(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          rows={2}
          placeholder={t('btw.placeholder', { defaultValue: 'Ask a side question…' })}
          className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-hidden focus:ring-2 focus:ring-ring"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              if (thinking || exchanges.length === 0) return;
              setError('');
              if (!onHandoff(exchanges)) {
                setError(t('btw.handoffFailed', { defaultValue: 'Could not hand off this side chat to the main chat.' }));
              }
            }}
            disabled={thinking || exchanges.length === 0}
            className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('btw.handoff', { defaultValue: 'Hand off to chat' })}
          </button>
          <button
            type="submit"
            disabled={thinking || !followUp.trim()}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('btw.send', { defaultValue: 'Send' })}
          </button>
        </div>
      </form>
    </aside>
  );
}
