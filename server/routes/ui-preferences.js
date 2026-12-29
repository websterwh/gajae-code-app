import express from 'express';

import { appConfigDb } from '../modules/database/index.js';
import { asyncHandler } from '../shared/utils.js';

const SYNCED_KEYS = ['defaultUseWorktree', 'showImagePreviews', 'voiceEnabled', 'voiceStreaming'];

/**
 * Per-user UI preferences shared across all devices: default run location
 * (worktree vs workspace checkout), image preview visibility, and voice
 * settings. Only values a user actually set are returned, so an unset key never
 * overrides a device's local choice. Revisions advance on each write so
 * connected clients resync.
 */
export function createUiPreferencesRouter({ broadcast }) {
  const router = express.Router();
  const key = (request) => `uiPreferences.v1.${request.user.id}`;
  const read = (request) => {
    const stored = appConfigDb.get(key(request));
    const empty = { revision: 0, preferences: {} };
    if (!stored) return empty;
    try {
      const parsed = JSON.parse(stored);
      const preferences = {};
      const rawPrefs = parsed?.preferences && typeof parsed.preferences === 'object' ? parsed.preferences : parsed;
      for (const name of SYNCED_KEYS) {
        if (typeof rawPrefs?.[name] === 'boolean') preferences[name] = rawPrefs[name];
      }
      return {
        revision: Number.isInteger(parsed?.revision) && parsed.revision >= 0 ? parsed.revision : 0,
        preferences,
      };
    } catch {
      return empty;
    }
  };

  router.get('/', asyncHandler((request, response) => response.json(read(request))));

  router.put('/', asyncHandler((request, response) => {
    const patch = request.body && typeof request.body === 'object' ? request.body : null;
    if (!patch) {
      return response.status(400).json({ error: 'Request body must be an object' });
    }
    const updates = {};
    for (const [name, value] of Object.entries(patch)) {
      if (!SYNCED_KEYS.includes(name)) {
        return response.status(400).json({ error: `Unsupported preference: ${name}` });
      }
      if (typeof value !== 'boolean') {
        return response.status(400).json({ error: `${name} must be a boolean` });
      }
      updates[name] = value;
    }
    if (Object.keys(updates).length === 0) {
      return response.status(400).json({ error: 'At least one supported preference is required' });
    }
    const current = read(request);
    const revision = current.revision + 1;
    const preferences = { ...current.preferences, ...updates };
    appConfigDb.set(key(request), JSON.stringify({ revision, preferences }));
    broadcast({ kind: 'ui_preferences_changed', revision, preferences });
    return response.json({ revision, preferences });
  }));

  return router;
}
