import express from 'express';

import { sessionDraftsDb } from '../modules/database/index.js';
import { asyncHandler } from '../shared/utils.js';

const MAX_SESSION_ID_LENGTH = 2048;
const MAX_DRAFT_LENGTH = 512 * 1024;

function parseSessionId(raw) {
  if (typeof raw !== 'string' || !raw.length || raw.length > MAX_SESSION_ID_LENGTH) return null;
  if (raw.startsWith('draft-tab:')) return null;
  return raw;
}

function parseOptionalRevision(value) {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed >= 0) return { ok: true, value: parsed };
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return { ok: true, value };
  }
  return { ok: false, value: undefined };
}

/**
 * Per-user unsent message drafts shared across devices, keyed by session id.
 * Emptied drafts keep a tombstone row with a bumped revision so another device
 * with an older cached draft never resurrects a sent or cleared message.
 * Broadcasts carry metadata only — clients fetch draft text over HTTP so no
 * draft content is pushed on the shared WebSocket fan-out.
 */
export function createSessionDraftsRouter({ broadcast }) {
  const router = express.Router();

  router.get('/', asyncHandler((request, response) => {
    response.json({ drafts: sessionDraftsDb.list(request.user.id) });
  }));

  router.get('/:sessionId', asyncHandler((request, response) => {
    const sessionId = parseSessionId(request.params.sessionId);
    if (!sessionId) return response.status(400).json({ error: 'Invalid session id' });
    return response.json(sessionDraftsDb.get(request.user.id, sessionId));
  }));

  router.put('/:sessionId', asyncHandler((request, response) => {
    const sessionId = parseSessionId(request.params.sessionId);
    if (!sessionId) return response.status(400).json({ error: 'Invalid session id' });
    const body = request.body && typeof request.body === 'object' ? request.body : null;
    if (!body || typeof body.input !== 'string') {
      return response.status(400).json({ error: 'input must be a string' });
    }
    if (body.input.length > MAX_DRAFT_LENGTH) {
      return response.status(400).json({ error: 'Draft exceeds maximum length' });
    }
    const revision = parseOptionalRevision(body.revision);
    if (!revision.ok) {
      return response.status(400).json({ error: 'revision must be a non-negative integer' });
    }

    const result = sessionDraftsDb.put(request.user.id, sessionId, body.input, revision.value);
    if (result.conflict) return response.status(409).json(result.current);
    if (result.changed) {
      broadcast({
        kind: 'session_draft_changed',
        sessionId,
        revision: result.draft.revision,
        updatedAt: result.draft.updatedAt,
      });
    }
    return response.json(result.draft);
  }));

  router.delete('/:sessionId', asyncHandler((request, response) => {
    const sessionId = parseSessionId(request.params.sessionId);
    if (!sessionId) return response.status(400).json({ error: 'Invalid session id' });
    const rawRevision = request.body?.revision ?? request.query?.revision;
    const revision = parseOptionalRevision(rawRevision);
    if (!revision.ok) {
      return response.status(400).json({ error: 'revision must be a non-negative integer' });
    }

    const result = sessionDraftsDb.put(request.user.id, sessionId, '', revision.value);
    if (result.conflict) return response.status(409).json(result.current);
    if (result.changed) {
      broadcast({
        kind: 'session_draft_changed',
        sessionId,
        revision: result.draft.revision,
        updatedAt: result.draft.updatedAt,
      });
    }
    return response.json(result.draft);
  }));

  return router;
}
