import { getConnection } from '@/modules/database/connection.js';

export type SessionDraftRecord = {
  sessionId: string;
  input: string;
  revision: number;
  updatedAt: number;
};

type SessionDraftRow = {
  session_id: string;
  input: string;
  revision: number;
  updated_at: number;
};

export type SessionDraftPutResult =
  | { conflict: true; current: SessionDraftRecord }
  | { conflict: false; draft: SessionDraftRecord; changed: boolean };

function toRecord(row: SessionDraftRow | undefined, sessionId: string): SessionDraftRecord {
  if (!row) {
    return { sessionId, input: '', revision: 0, updatedAt: 0 };
  }
  return {
    sessionId: row.session_id,
    input: row.input,
    revision: row.revision,
    updatedAt: row.updated_at,
  };
}

function getDraft(userId: number, sessionId: string): SessionDraftRecord {
  const row = getConnection()
    .prepare('SELECT session_id, input, revision, updated_at FROM session_drafts WHERE user_id = ? AND session_id = ?')
    .get(userId, sessionId) as SessionDraftRow | undefined;
  return toRecord(row, sessionId);
}

function listDrafts(userId: number, limit = 500): SessionDraftRecord[] {
  const capped = Math.max(1, Math.min(500, Math.floor(limit)));
  const rows = getConnection()
    .prepare(`
      SELECT session_id, input, revision, updated_at
      FROM session_drafts
      WHERE user_id = ? AND length(input) > 0
      ORDER BY updated_at DESC
      LIMIT ?
    `)
    .all(userId, capped) as SessionDraftRow[];
  return rows.map((row) => toRecord(row, row.session_id));
}

function putDraft(
  userId: number,
  sessionId: string,
  input: string,
  expectedRevision?: number,
): SessionDraftPutResult {
  const db = getConnection();
  const tx = db.transaction((): SessionDraftPutResult => {
    const current = getDraft(userId, sessionId);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      return { conflict: true, current };
    }
    if (current.revision > 0 && current.input === input) {
      return { conflict: false, draft: current, changed: false };
    }
    if (current.revision === 0 && input === '') {
      return { conflict: false, draft: current, changed: false };
    }
    const revision = current.revision + 1;
    const updatedAt = Date.now();
    db.prepare(`
      INSERT INTO session_drafts (user_id, session_id, input, revision, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, session_id) DO UPDATE SET
        input = excluded.input,
        revision = excluded.revision,
        updated_at = excluded.updated_at
    `).run(userId, sessionId, input, revision, updatedAt);
    return {
      conflict: false,
      draft: { sessionId, input, revision, updatedAt },
      changed: true,
    };
  });
  return tx();
}

export const sessionDraftsDb = {
  get: getDraft,
  list: listDrafts,
  put: putDraft,
};
