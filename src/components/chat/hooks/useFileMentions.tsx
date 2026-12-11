import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, KeyboardEvent, RefObject, SetStateAction } from 'react';

import { api } from '../../../utils/api';
import { escapeRegExp } from '../utils/chatFormatting';
import { rankFiles, type MentionableFile } from '../utils/fileMentionRanking';
import { findFileMentionToken } from '../utils/fileMentionToken';
export type { MentionableFile } from '../utils/fileMentionRanking';
import type { Project } from '../../../types/app';

interface UseFileMentionsOptions { selectedProject: Project | null; sessionId?: string | null; executionCwd?: string | null; input: string; setInput: Dispatch<SetStateAction<string>>; textareaRef: RefObject<HTMLTextAreaElement | null>; }

const EMPTY_FILES: MentionableFile[] = [];

export function useFileMentions({ selectedProject, sessionId, executionCwd, input, setInput, textareaRef }: UseFileMentionsOptions) {
  const [listing, setListing] = useState<{ scope: string; files: MentionableFile[]; at: number } | null>(null);
  const [failedScope, setFailedScope] = useState<string | null>(null);
  const [mentions, setMentions] = useState<string[]>([]);
  const [showFileDropdown, setShowFileDropdown] = useState(false);
  const [selectedFileIndex, setSelectedFileIndex] = useState(-1);
  const [cursorPosition, setCursorPosition] = useState(0);
  const [mentionStartPosition, setMentionStartPosition] = useState(-1);

  const projectId = selectedProject?.projectId;
  const mention = useMemo(() => {
    const token = findFileMentionToken(input, cursorPosition);
    // /move already has its own dedicated directory picker.
    return token?.kind === 'path' && /^\/move(?:\s|$)/u.test(input) ? null : token;
  }, [input, cursorPosition]);
  const query = mention?.query ?? '';
  const pathDirectory = mention?.kind === 'path' ? query.slice(0, query.lastIndexOf('/') + 1) : null;
  // A directory listing remains cached as the user types more of its last segment.
  const scope = JSON.stringify([projectId, sessionId, executionCwd, mention?.kind, pathDirectory ?? query]);
  const wantsFiles = mention !== null;
  const loaded = listing?.scope === scope;
  const fresh = loaded && Date.now() - listing.at < 30_000;
  const files = loaded && listing ? listing.files : EMPTY_FILES;
  const filteredFiles = useMemo(() => mention ? rankFiles(files, mention.query) : EMPTY_FILES, [files, mention]);

  useEffect(() => {
    if (!projectId || !wantsFiles || fresh) return;
    const request = new AbortController();

    const load = async () => {
      try {
        const response = mention?.kind === 'path'
          ? await api.browseFilesystem(pathDirectory, { signal: request.signal })
          : await api.mentionFiles(projectId, query, { signal: request.signal }, sessionId ?? undefined);
        if (response.ok) {
          const payload = await response.json() as {
            files?: MentionableFile[];
            suggestions?: Array<{ name?: unknown; path?: unknown; type?: unknown }>;
          };
          const files: MentionableFile[] = mention?.kind === 'path'
            ? (Array.isArray(payload.suggestions) ? payload.suggestions : [])
              .filter((entry) => typeof entry.name === 'string' && typeof entry.path === 'string' && entry.path.startsWith('/'))
              .map((entry) => ({
                name: entry.name as string,
                path: entry.path as string,
                type: entry.type === 'directory' ? 'directory' : 'file',
              }))
            : (Array.isArray(payload.files) ? payload.files : []);
          if (!request.signal.aborted) {
            setFailedScope(null);
            setListing({ scope, files, at: Date.now() });
          }
        } else if (!request.signal.aborted) setFailedScope(scope);
      } catch {
        if (!request.signal.aborted) setFailedScope(scope);
      }
    };

    const timer = window.setTimeout(() => void load(), query ? 150 : 0);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [projectId, sessionId, scope, wantsFiles, fresh, query, mention?.kind, pathDirectory]);

  useEffect(() => {
    if (!mention) {
      setShowFileDropdown(false);
      setMentionStartPosition(-1);
      return;
    }

    setMentionStartPosition(mention.marker);
    setShowFileDropdown(true);
    setSelectedFileIndex(-1);
  }, [mention]);

  const activePaths = useMemo(() => mentions.filter((path) => input.includes(path)), [mentions, input]);
  const mentionPaths = useMemo(() => Array.from(new Set(activePaths)).sort((a, b) => b.length - a.length), [activePaths]);
  const mentionExpression = useMemo(() => mentionPaths.length ? new RegExp(`(${mentionPaths.map(escapeRegExp).join('|')})`, 'g') : null, [mentionPaths]);
  const mentionPathSet = useMemo(() => new Set(mentionPaths), [mentionPaths]);

  const renderInputWithMentions = useCallback((text: string) => {
    if (!text || !mentionExpression) return text;
    return text.split(mentionExpression).map((part, index) => mentionPathSet.has(part)
      ? <span key={`mention-${index}`} className="-ml-0.5 rounded-md bg-primary/20 box-decoration-clone px-0.5 text-transparent">{part}</span>
      : <span key={`text-${index}`}>{part}</span>);
  }, [mentionExpression, mentionPathSet]);

  const selectFile = useCallback((file: MentionableFile) => {
    const prefix = input.slice(0, mentionStartPosition);
    const fromMarker = input.slice(mentionStartPosition);
    const firstSpace = fromMarker.indexOf(' ');
    const suffix = firstSpace < 0 ? '' : fromMarker.slice(firstSpace);
    const directory = mention?.kind === 'path' && file.type === 'directory';
    // Selecting a directory continues completion; selecting a file ends it.
    const chosen = directory ? `${file.path.replace(/\/+$/u, '')}/` : file.path;
    const nextInput = `${prefix}${chosen}${directory ? '' : ' '}${suffix}`;
    const nextPosition = prefix.length + chosen.length + (directory ? 0 : 1);
    const textarea = textareaRef.current;

    if (textarea && !textarea.matches(':focus')) textarea.focus();
    setInput(nextInput);
    setCursorPosition(nextPosition);
    setMentions((previous) => previous.includes(file.path) ? previous : [...previous, file.path]);
    setShowFileDropdown(directory);
    setMentionStartPosition(-1);

    if (!textarea) return;
    requestAnimationFrame(() => {
      const current = textareaRef.current;
      if (!current) return;
      current.setSelectionRange(nextPosition, nextPosition);
      if (!current.matches(':focus')) current.focus();
    });
  }, [mentionStartPosition, input, mention?.kind, setInput, textareaRef]);

  const handleFileMentionsKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!showFileDropdown) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      setShowFileDropdown(false);
      return true;
    }
    if (!filteredFiles.length) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedFileIndex((index) => index < filteredFiles.length - 1 ? index + 1 : 0);
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedFileIndex((index) => index > 0 ? index - 1 : filteredFiles.length - 1);
      return true;
    }
    if (event.key === 'Tab' || event.key === 'Enter') {
      event.preventDefault();
      selectFile(filteredFiles[selectedFileIndex >= 0 ? selectedFileIndex : 0]);
      return true;
    }
    return false;
  }, [filteredFiles, selectedFileIndex, selectFile, showFileDropdown]);

  const fileMentionStatus = !projectId ? 'unavailable' : failedScope === scope ? 'unavailable' : !loaded ? 'loading' : 'ready';
  return { showFileDropdown, fileMentionStatus, filteredFiles, selectedFileIndex, renderInputWithMentions, selectFile, setCursorPosition, handleFileMentionsKeyDown };
}
