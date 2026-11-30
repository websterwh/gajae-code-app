import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Dialog, DialogContent } from '../../../shared/view/ui';
import type { ChatMessage } from '../types/types';

/**
 * The app's `/tree`: the conversation's prompts, newest first, filterable.
 *
 * The terminal command's full tree (every branch, with the ability to fork
 * from any node) is not what the app needed; the part that made it useful was
 * finding one prompt in a long conversation without scrolling. This lists the
 * user's own prompts so a filter narrows to the turn they remember, and
 * choosing one scrolls that message into view.
 */
export type SessionTreePrompt = {
  /** The message's `data-message-anchor`, which is what the transcript renders. */
  anchor: string;
  content: string;
  timestamp: string | number | Date;
  /** 1-based position among the conversation's prompts. */
  position: number;
};

const compact = (value: string): string => value.replace(/\s+/gu, ' ').trim();

const timeLabel = (timestamp: string | number | Date): string => {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

type SessionTreeDialogProps = {
  open: boolean;
  /** `/tree <text>` opens with that text already filtering the list. */
  initialQuery?: string;
  prompts: readonly SessionTreePrompt[];
  loading?: boolean;
  incomplete?: boolean;
  onRetry?: () => void;
  onClose: () => void;
  onSelect: (prompt: SessionTreePrompt) => void;
};

export default function SessionTreeDialog({ open, initialQuery = '', prompts, loading = false, incomplete = false, onRetry, onClose, onSelect }: SessionTreeDialogProps) {
  const { t } = useTranslation('chat');
  const [query, setQuery] = useState(initialQuery);
  const deferredQuery = useDeferredValue(query);
  const [activeIndex, setActiveIndex] = useState(0);
  const [limit, setLimit] = useState(100);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setActiveIndex(0);
    setLimit(100);
  }, [open, initialQuery]);

  // Newest first: the prompt someone wants is usually the one they just sent.
  const ordered = useMemo(() => {
    if (!open) return [];
    return [...prompts].sort((left, right) => {
      const difference = new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime();
      return (Number.isFinite(difference) ? difference : 0) || right.position - left.position;
    });
  }, [open, prompts]);
  const visible = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    return needle ? ordered.filter(prompt => prompt.content.toLowerCase().includes(needle)) : ordered;
  }, [ordered, deferredQuery]);

  useEffect(() => {
    setActiveIndex(0);
    setLimit(100);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= limit) {
      setLimit(activeIndex + 100);
      return;
    }
    listRef.current
      ?.querySelector<HTMLElement>(`[data-prompt-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, limit]);

  const choose = (prompt: SessionTreePrompt | undefined) => {
    if (!prompt) return;
    onSelect(prompt);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        aria-labelledby={titleId}
        wrapperClassName="z-9999"
        className="flex max-h-[80vh] w-[calc(100%-2rem)] max-w-lg flex-col overflow-hidden rounded-xl border-border bg-background p-0 text-foreground shadow-2xl"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 px-4 pt-4 pb-2">
          <div className="min-w-0">
            <h2 id={titleId} className="text-sm font-semibold text-foreground">{t('tree.title')}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{t('tree.description')}</p>
          </div>
          <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
            {t('tree.prompts', { count: prompts.length })}
          </span>
        </div>

        <div className="shrink-0 px-4 pb-2">
          <span className="relative block">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setActiveIndex((current) => Math.min(visible.length - 1, current + 1));
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setActiveIndex((current) => Math.max(0, current - 1));
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  if (query === deferredQuery) choose(visible[activeIndex]);
                }
              }}
              aria-label={t('tree.search')}
              placeholder={t('tree.placeholder')}
              autoFocus
              className="h-9 w-full touch-manipulation rounded-lg border border-input bg-card pr-2.5 pl-8 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary"
            />
          </span>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" role="listbox" aria-label={t('tree.title')}>
          {loading && <p role="status" className="px-3 py-3 text-xs text-muted-foreground">{t('tree.loadingHistory', { defaultValue: 'Loading conversation history…' })}</p>}
          {!loading && incomplete && (
            <div role="status" className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
              <span>{t('tree.partialHistory', { defaultValue: 'Only loaded prompts are shown. Older messages may require paged history.' })}</span>
              {onRetry && <button type="button" onClick={onRetry} className="shrink-0 rounded border border-border px-2 py-1">{t('tree.retryHistory', { defaultValue: 'Retry' })}</button>}
            </div>
          )}
          {!loading && prompts.length === 0 && (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">{t('tree.empty')}</p>
          )}
          {!loading && prompts.length > 0 && visible.length === 0 && (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">{t('tree.noMatches')}</p>
          )}
          {visible.slice(0, limit).map((prompt, index) => (
            <button
              key={`${prompt.anchor}:${prompt.position}`}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              data-prompt-index={index}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(prompt)}
              className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                index === activeIndex ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent/60'
              }`}
            >
              <span className="mt-0.5 w-8 shrink-0 text-right font-mono text-[11px] text-muted-foreground">{prompt.position}</span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-xs leading-5">{compact(prompt.content) || '—'}</span>
                <span className="mt-0.5 block text-[10px] text-muted-foreground">{timeLabel(prompt.timestamp)}</span>
              </span>
            </button>
          ))}
          {visible.length > limit && <button type="button" onClick={() => setLimit(value => value + 100)} className="w-full rounded-lg px-3 py-2 text-xs text-muted-foreground hover:bg-accent">{t('tree.showMore', { defaultValue: 'Show more prompts' })}</button>}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          <CornerDownLeft className="h-3 w-3" aria-hidden />
          {t('tree.jumpHint')}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The prompts in a transcript, in send order, each with its rendered anchor. */
export function sessionTreePrompts(
  messages: readonly ChatMessage[],
  anchorOf: (message: ChatMessage) => string | null,
): SessionTreePrompt[] {
  const prompts: SessionTreePrompt[] = [];
  for (const message of messages) {
    if (message.type !== 'user' || message.isSystemNotice) continue;
    const content = String(message.content ?? '');
    if (!content.trim()) continue;
    const anchor = anchorOf(message);
    if (!anchor) continue;
    prompts.push({ anchor, content, timestamp: message.timestamp, position: prompts.length + 1 });
  }
  return prompts;
}
