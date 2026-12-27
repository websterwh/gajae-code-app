import express from 'express';

import { appConfigDb } from '../modules/database/index.js';
import { asyncHandler } from '../shared/utils.js';

const MAX_TABS = 500;
const MAX_CLOSED = 300;
const text = (value, limit) => typeof value === 'string' && value.length <= limit;

function parseState(value) {
  if (!Array.isArray(value?.tabs) || value.tabs.length > MAX_TABS) return null;
  if (!Array.isArray(value.closed) || value.closed.length > MAX_CLOSED) return null;
  if (!value.closed.every((id) => text(id, 200))) return null;
  if (!value.tabs.every((tab) => tab?.id && text(tab.id, 200) && text(tab.title, 1000) && text(tab.project, 1000))) return null;
  return {
    tabs: value.tabs.map(({ id, title, project, pinned }) => ({ id, title, project, pinned: pinned === true })),
    closed: value.closed,
  };
}

/**
 * The open session tabs a person shares between browsers. Writes name the
 * revision they were based on; a stale one gets the current state back to merge.
 */
export function createSessionTabsRouter({ broadcast }) {
  const router = express.Router();
  const key = (request) => `sessionTabs.v1.${request.user.id}`;
  const read = (request) => {
    const stored = appConfigDb.get(key(request));
    return stored ? JSON.parse(stored) : { revision: 0, state: { tabs: [], closed: [] } };
  };

  router.get('/', asyncHandler((request, response) => response.json(read(request))));

  router.put('/', asyncHandler((request, response) => {
    const state = parseState(request.body?.state);
    if (!state) return response.status(400).json({ error: 'Invalid session tabs' });
    const current = read(request);
    if (request.body.revision !== current.revision) return response.status(409).json(current);
    const revision = current.revision + 1;
    appConfigDb.set(key(request), JSON.stringify({ revision, state }));
    broadcast({ kind: 'session_tabs_changed', revision });
    return response.json({ revision });
  }));

  return router;
}
