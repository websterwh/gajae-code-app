import express from 'express';

import { appConfigDb } from '../modules/database/index.js';
import { asyncHandler } from '../shared/utils.js';

const DEFAULT_USE_WORKTREE = true;

/**
 * Per-user default run location (new worktree vs workspace checkout) shared
 * across all devices. Revisions advance on each write so connected clients can
 * resync when another device changes the preference.
 */
export function createRunLocationDefaultRouter({ broadcast }) {
  const router = express.Router();
  const key = (request) => `runLocationDefault.v1.${request.user.id}`;
  const read = (request) => {
    const stored = appConfigDb.get(key(request));
    if (!stored) return { revision: 0, defaultUseWorktree: DEFAULT_USE_WORKTREE };
    try {
      const parsed = JSON.parse(stored);
      return {
        revision: Number.isInteger(parsed?.revision) && parsed.revision >= 0 ? parsed.revision : 0,
        defaultUseWorktree: typeof parsed?.defaultUseWorktree === 'boolean' ? parsed.defaultUseWorktree : DEFAULT_USE_WORKTREE,
      };
    } catch {
      return { revision: 0, defaultUseWorktree: DEFAULT_USE_WORKTREE };
    }
  };

  router.get('/', asyncHandler((request, response) => response.json(read(request))));

  router.put('/', asyncHandler((request, response) => {
    const defaultUseWorktree = request.body?.defaultUseWorktree;
    if (typeof defaultUseWorktree !== 'boolean') {
      return response.status(400).json({ error: 'defaultUseWorktree must be a boolean' });
    }
    const current = read(request);
    const revision = current.revision + 1;
    appConfigDb.set(key(request), JSON.stringify({ revision, defaultUseWorktree }));
    broadcast({ kind: 'run_location_default_changed', revision, defaultUseWorktree });
    return response.json({ revision, defaultUseWorktree });
  }));

  return router;
}
