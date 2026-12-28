import { useEffect } from 'react';

import type { ServerEvent } from '../contexts/WebSocketContext';
import { authenticatedFetch } from '../utils/api';

import { useResumeSignal } from './useResumeSignal';
import { applyUiPreferencePatch } from './useUiPreferences';

const ENDPOINT = '/api/user/run-location-default';

type ServerRunLocationDefault = {
  revision: number;
  defaultUseWorktree: boolean;
};

let lastKnownRevision = 0;

function applyRemote(data: unknown): void {
  if (!data || typeof data !== 'object') return;
  const record = data as Partial<ServerRunLocationDefault>;
  if (typeof record.defaultUseWorktree !== 'boolean') return;
  const revision = typeof record.revision === 'number' && Number.isInteger(record.revision) ? record.revision : 0;
  if (revision <= 0) return;
  if (revision < lastKnownRevision) return;
  lastKnownRevision = revision;
  applyUiPreferencePatch({ defaultUseWorktree: record.defaultUseWorktree });
}

export async function pullServerRunLocationDefault(): Promise<void> {
  try {
    const response = await authenticatedFetch(ENDPOINT);
    if (!response.ok) return;
    applyRemote(await response.json());
  } catch {
    // Offline or restarting: next reconnect or wake will try again.
  }
}

export async function pushServerRunLocationDefault(defaultUseWorktree: boolean): Promise<void> {
  try {
    const response = await authenticatedFetch(ENDPOINT, {
      method: 'PUT',
      body: JSON.stringify({ defaultUseWorktree }),
    });
    if (!response.ok) return;
    applyRemote(await response.json());
  } catch (error) {
    console.warn('[RunLocationDefault]', error);
  }
}

export function resetRunLocationDefaultSyncForTest(): void {
  lastKnownRevision = 0;
}

export function useRunLocationDefaultSync(subscribe: (listener: (event: ServerEvent) => void) => () => void): void {
  useEffect(() => {
    void pullServerRunLocationDefault();
    const stopEvents = subscribe((event) => {
      if (event.kind === 'run_location_default_changed') {
        if (typeof event.defaultUseWorktree === 'boolean' && typeof event.revision === 'number') {
          applyRemote({ revision: event.revision, defaultUseWorktree: event.defaultUseWorktree });
        } else {
          void pullServerRunLocationDefault();
        }
      } else if (event.kind === 'websocket_reconnected') {
        void pullServerRunLocationDefault();
      }
    });
    return () => { stopEvents(); };
  }, [subscribe]);

  useResumeSignal(() => {
    void pullServerRunLocationDefault();
  });
}
