import { useEffect } from 'react';

import type { ServerEvent } from '../contexts/WebSocketContext';
import { authenticatedFetch } from '../utils/api';

import { useResumeSignal } from './useResumeSignal';
import { applyUiPreferencePatch } from './useUiPreferences';

const ENDPOINT = '/api/user/ui-preferences';

export type SyncedUiPreferences = {
  defaultUseWorktree: boolean;
  showImagePreviews: boolean;
  voiceEnabled: boolean;
  voiceStreaming: boolean;
};

type SyncedUiPreferenceKey = keyof SyncedUiPreferences;

const SYNCED_KEYS: readonly SyncedUiPreferenceKey[] = [
  'defaultUseWorktree',
  'showImagePreviews',
  'voiceEnabled',
  'voiceStreaming',
];

type ServerUiPreferences = {
  revision: number;
  preferences: Partial<SyncedUiPreferences>;
};

let lastKnownRevision = 0;

function extractPatch(raw: unknown): Partial<SyncedUiPreferences> {
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as Record<string, unknown>;
  const patch: Partial<SyncedUiPreferences> = {};
  for (const key of SYNCED_KEYS) {
    if (typeof record[key] === 'boolean') patch[key] = record[key];
  }
  return patch;
}

function applyRemote(data: unknown): void {
  if (!data || typeof data !== 'object') return;
  const record = data as Partial<ServerUiPreferences>;
  const revision = typeof record.revision === 'number' && Number.isInteger(record.revision) ? record.revision : 0;
  if (revision <= 0 || revision < lastKnownRevision) return;
  const patch = extractPatch(record.preferences);
  if (Object.keys(patch).length === 0) return;
  lastKnownRevision = revision;
  applyUiPreferencePatch(patch);
}

export async function pullServerUiPreferences(): Promise<void> {
  try {
    const response = await authenticatedFetch(ENDPOINT);
    if (!response.ok) return;
    applyRemote(await response.json());
  } catch {
    // Offline or restarting: next reconnect or wake will try again.
  }
}

export async function pushServerUiPreferences(patch: Partial<SyncedUiPreferences>): Promise<void> {
  const sanitized = extractPatch(patch);
  if (Object.keys(sanitized).length === 0) return;
  try {
    const response = await authenticatedFetch(ENDPOINT, {
      method: 'PUT',
      body: JSON.stringify(sanitized),
    });
    if (!response.ok) return;
    applyRemote(await response.json());
  } catch (error) {
    console.warn('[UiPreferencesSync]', error);
  }
}

export function resetUiPreferencesSyncForTest(): void {
  lastKnownRevision = 0;
}

export function useUiPreferencesSync(subscribe: (listener: (event: ServerEvent) => void) => () => void): void {
  useEffect(() => {
    void pullServerUiPreferences();
    const stopEvents = subscribe((event) => {
      if (event.kind === 'ui_preferences_changed') {
        if (typeof event.revision === 'number' && event.preferences && typeof event.preferences === 'object') {
          applyRemote({ revision: event.revision, preferences: event.preferences });
        } else {
          void pullServerUiPreferences();
        }
      } else if (event.kind === 'websocket_reconnected') {
        void pullServerUiPreferences();
      }
    });
    return () => { stopEvents(); };
  }, [subscribe]);

  useResumeSignal(() => {
    void pullServerUiPreferences();
  });
}
