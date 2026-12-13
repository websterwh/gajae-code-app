import express from 'express';

import { asyncHandler } from '../shared/utils.js';

const CONFIG_KEY = 'desktop-ui-preferences-v1';
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeSessionTabs(value) {
  if (!isRecord(value) || typeof value.enabled !== 'boolean') return null;
  if (value.style !== 'compact' && value.style !== 'browser') return null;
  return { enabled: value.enabled, style: value.style };
}

function readStoredSessionTabs(raw) {
  if (typeof raw !== 'string') return null;
  try { return normalizeSessionTabs(JSON.parse(raw)); } catch { return null; }
}

/**
 * Local desktop preferences must not rely on WebKit localStorage: the native
 * supervisor intentionally assigns a fresh loopback port on every launch, so
 * the workspace origin (and therefore its localStorage namespace) changes.
 * This narrow API stores only non-sensitive UI preferences in the local
 * runtime's app_config database, behind the per-launch desktop cookie.
 */
export function createDesktopUiPreferencesRouter({ configStore }) {
  if (!configStore || typeof configStore.get !== 'function' || typeof configStore.set !== 'function') {
    throw new TypeError('desktop_ui_preferences_store_required');
  }

  const router = express.Router();
  router.get('/', asyncHandler((_request, response) => {
    response.set('Cache-Control', 'no-store');
    try {
      return response.json({ sessionTabs: readStoredSessionTabs(configStore.get(CONFIG_KEY)) });
    } catch {
      return response.status(503).json({ error: 'desktop_ui_preferences_unavailable' });
    }
  }));

  router.put('/', asyncHandler((request, response) => {
    response.set('Cache-Control', 'no-store');
    const sessionTabs = normalizeSessionTabs(request.body?.sessionTabs);
    if (!sessionTabs) return response.status(400).json({ error: 'invalid_desktop_ui_preferences' });
    try {
      configStore.set(CONFIG_KEY, JSON.stringify(sessionTabs));
      return response.json({ sessionTabs });
    } catch {
      return response.status(503).json({ error: 'desktop_ui_preferences_unavailable' });
    }
  }));

  return router;
}
