import { useEffect } from 'react';

import type { ServerEvent } from '../../../contexts/WebSocketContext';
import { useResumeSignal } from '../../../hooks/useResumeSignal';
import { authenticatedFetch } from '../../../utils/api';

const ENDPOINT = '/api/user/session-drafts';
const DRAFT_TAB_PREFIX = 'draft-tab:';

export type RemoteSessionDraft = {
  sessionId: string;
  input: string;
  revision: number;
  updatedAt: number;
};

export type PushSessionDraftResult =
  | { ok: true; draft: RemoteSessionDraft }
  | { ok: false; conflict: true; current: RemoteSessionDraft }
  | { ok: false; conflict: false };

export type SessionDraftSyncEvent =
  | { kind: 'changed'; sessionId: string; revision: number; updatedAt: number }
  | { kind: 'resync' };

type Listener = (event: SessionDraftSyncEvent) => void;
const listeners = new Set<Listener>();

export function isSyncableSessionId(conversation: string | null | undefined): conversation is string {
  return typeof conversation === 'string' && conversation.length > 0 && !conversation.startsWith(DRAFT_TAB_PREFIX);
}

export function subscribeSessionDraftChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function emitSessionDraftChange(event: SessionDraftSyncEvent): void {
  for (const listener of listeners) listener(event);
}

function parseRemoteDraft(raw: unknown, fallbackSessionId: string): RemoteSessionDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Partial<RemoteSessionDraft>;
  if (typeof record.input !== 'string') return null;
  if (typeof record.revision !== 'number' || !Number.isSafeInteger(record.revision) || record.revision < 0) return null;
  return {
    sessionId: typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : fallbackSessionId,
    input: record.input,
    revision: record.revision,
    updatedAt: typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0,
  };
}

export async function pullServerSessionDraft(sessionId: string): Promise<RemoteSessionDraft | null> {
  if (!isSyncableSessionId(sessionId)) return null;
  try {
    const response = await authenticatedFetch(`${ENDPOINT}/${encodeURIComponent(sessionId)}`);
    if (!response.ok) return null;
    return parseRemoteDraft(await response.json(), sessionId);
  } catch {
    return null;
  }
}

export async function pushServerSessionDraft(
  sessionId: string,
  input: string,
  revision?: number,
): Promise<PushSessionDraftResult> {
  if (!isSyncableSessionId(sessionId)) return { ok: false, conflict: false };
  try {
    const body: { input: string; revision?: number } = { input };
    if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0) {
      body.revision = revision;
    }
    const response = await authenticatedFetch(`${ENDPOINT}/${encodeURIComponent(sessionId)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    if (response.status === 409) {
      const current = parseRemoteDraft(await response.json(), sessionId);
      if (current) return { ok: false, conflict: true, current };
      return { ok: false, conflict: false };
    }
    if (!response.ok) return { ok: false, conflict: false };
    const draft = parseRemoteDraft(await response.json(), sessionId);
    return draft ? { ok: true, draft } : { ok: false, conflict: false };
  } catch {
    return { ok: false, conflict: false };
  }
}

/**
 * Fans WebSocket draft-change notifications and reconnect/resume signals out
 * to mounted composer draft controllers without coupling them to WebSocketContext.
 */
export function useSessionDraftSync(subscribe: (listener: (event: ServerEvent) => void) => () => void): void {
  useEffect(() => {
    const stopEvents = subscribe((event) => {
      if (event.kind === 'session_draft_changed' && typeof event.sessionId === 'string' && isSyncableSessionId(event.sessionId)) {
        emitSessionDraftChange({
          kind: 'changed',
          sessionId: event.sessionId,
          revision: typeof event.revision === 'number' ? event.revision : 0,
          updatedAt: typeof event.updatedAt === 'number' ? event.updatedAt : 0,
        });
      } else if (event.kind === 'websocket_reconnected') {
        emitSessionDraftChange({ kind: 'resync' });
      }
    });
    return () => { stopEvents(); };
  }, [subscribe]);

  useResumeSignal(() => {
    emitSessionDraftChange({ kind: 'resync' });
  });
}
