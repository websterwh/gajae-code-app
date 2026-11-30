import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, KeyboardEvent, SetStateAction } from 'react';

import { api } from '../../../utils/api';

export type MoveFolderSuggestion = { name: string; path: string };

type UseMoveFolderSuggestionsOptions = {
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  /** Where a bare folder name is resolved when the session has no location yet. */
  basePath: string | null;
};

const MOVE_INPUT = /^\/move(?:\s+([^\n]*))?$/u;

/** `/move <partial>` with no newline: the only shape that suggests folders. */
export const moveArgument = (input: string): string | null => {
  const match = MOVE_INPUT.exec(input);
  if (!match) return null;
  return (match[1] ?? '').trim();
};

const trimSlashes = (value: string): string => value.replace(/\/+$/u, '');

const dirnameOf = (value: string): string => {
  const trimmed = trimSlashes(value);
  const index = trimmed.lastIndexOf('/');
  return index <= 0 ? '/' : trimmed.slice(0, index);
};

const basenameOf = (value: string): string => {
  const trimmed = trimSlashes(value);
  const index = trimmed.lastIndexOf('/');
  return index < 0 ? trimmed : trimmed.slice(index + 1);
};

/** The directory to list and the name prefix its entries must match. */
export const moveFolderListing = (
  query: string,
  basePath: string | null,
): { directory: string | null; prefix: string } | null => {
  if (!query) return { directory: basePath, prefix: '' };
  if (query === '~' || query === '/' || query === '.' || query === '..' || query.endsWith('/')) {
    const directory = query.startsWith('/') || query.startsWith('~')
      ? query : basePath ? `${trimSlashes(basePath)}/${query}` : null;
    return { directory, prefix: '' };
  }
  if (query.startsWith('/')) return { directory: dirnameOf(query), prefix: basenameOf(query) };
  // `~` is expanded by the browse endpoint, the same way the server resolves
  // the `/move` argument, so it is passed through rather than guessed here.
  if (query.startsWith('~/')) return { directory: dirnameOf(query), prefix: basenameOf(query) };
  if (query.includes('/')) {
    return { directory: `${trimSlashes(basePath ?? '')}/${dirnameOf(query)}`, prefix: basenameOf(query) };
  }
  return { directory: basePath, prefix: query };
};

/**
 * Folder suggestions for `/move`. Directories only, read from the same browse
 * endpoint the project picker uses, so the argument can be chosen instead of
 * remembered. A bare name is looked for under the session's current folder; a
 * path lists the directory its last segment names.
 */
export function useMoveFolderSuggestions({ input, setInput, basePath }: UseMoveFolderSuggestionsOptions) {
  const query = moveArgument(input);
  const [loaded, setLoaded] = useState<{ directory: string; entries: MoveFolderSuggestion[] } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const cache = useRef(new Map<string, { entries: MoveFolderSuggestion[]; at: number }>());
  const [selectedIndex, setSelectedIndex] = useState(-1);

  const listing = useMemo(() => (query === null ? null : moveFolderListing(query, basePath)), [basePath, query]);

  const directory = listing?.directory ?? null;
  const prefix = listing?.prefix.toLowerCase() ?? '';
  const suggestions = useMemo(() => {
    if (!directory || loaded?.directory !== directory || dismissed === input) return [];
    return loaded.entries
      .filter((entry) => entry.name === '..' || !entry.name.startsWith('.') || prefix.startsWith('.'))
      .filter((entry) => !prefix || entry.name.toLowerCase().startsWith(prefix))
      .slice(0, 12);
  }, [directory, loaded, prefix, dismissed, input]);

  useEffect(() => { setSelectedIndex(-1); }, [input, loaded]);

  useEffect(() => {
    if (!directory) return;
    const cached = cache.current.get(directory);
    if (cached && Date.now() - cached.at < 30_000) {
      setLoaded({ directory, entries: cached.entries });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api.browseFilesystem(directory, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) return null;
          const payload = await response.json() as { path?: string; suggestions?: Array<{ name?: unknown; path?: unknown; type?: unknown }> };
          const entries = (payload.suggestions ?? [])
            .filter((entry) => entry.type === undefined || entry.type === 'directory')
            .map((entry) => ({ name: String(entry.name ?? ''), path: String(entry.path ?? '') }))
            .filter((entry) => entry.name && entry.path);
          const current = payload.path;
          if (current && current !== '/') entries.unshift({ name: '..', path: dirnameOf(current) });
          return entries;
        })
        .then((entries) => {
          if (controller.signal.aborted || !entries) return;
          if (cache.current.size >= 16) {
            const oldest = cache.current.keys().next().value;
            if (oldest !== undefined) cache.current.delete(oldest);
          }
          cache.current.set(directory, { entries, at: Date.now() });
          setLoaded({ directory, entries });
        })
        .catch(() => { /* Aborted or unavailable; do not publish stale results. */ });
    }, 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [directory]);

  const showSuggestions = query !== null && suggestions.length > 0;

  const choose = useCallback((suggestion: MoveFolderSuggestion) => {
    const next = `/move ${suggestion.path}`;
    setSelectedIndex(-1);
    if (suggestion.name === '..') {
      setDismissed(null);
      setInput(next.endsWith('/') ? next : `${next}/`);
    } else {
      setDismissed(next);
      setInput(next);
    }
  }, [setInput]);

  const handleMoveSuggestionsKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!showSuggestions) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((index) => (index + 1) % suggestions.length);
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissed(input);
      setSelectedIndex(-1);
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && selectedIndex >= 0) {
      event.preventDefault();
      choose(suggestions[selectedIndex]);
      return true;
    }
    return false;
  }, [choose, input, selectedIndex, showSuggestions, suggestions]);

  return {
    showSuggestions,
    suggestions,
    selectedIndex,
    selectSuggestion: choose,
    handleMoveSuggestionsKeyDown,
  };
}
