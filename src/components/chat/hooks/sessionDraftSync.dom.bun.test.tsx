import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import type { ComposerDraft, ComposerDraftRepository, StoredComposerDraft } from '../utils/composerDraftStorage';
import { composerRouteKey } from '../utils/composerDraftStorage';
import { resetComposerFreezeForTests } from '../../../shared/composerFreeze';

import {
  isSyncableSessionId,
  type PushSessionDraftResult,
  type RemoteSessionDraft,
  type SessionDraftSyncEvent,
} from './sessionDraftSync';
import { useDurableComposerDraft, type ServerDraftSyncAdapter } from './useDurableComposerDraft';

class MemoryRepository implements ComposerDraftRepository {
  records = new Map<string, StoredComposerDraft>();
  loadDelayMs = 0;

  async load(route: { projectId: string; conversation: string | null }): Promise<StoredComposerDraft | null> {
    if (this.loadDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.loadDelayMs));
    return this.records.get(composerRouteKey(route)) ?? null;
  }

  async save(draft: ComposerDraft, expectedRevision: number): Promise<number> {
    const key = composerRouteKey(draft);
    const current = this.records.get(key);
    assert.equal(current?.revision ?? 0, expectedRevision);
    const revision = expectedRevision + 1;
    this.records.set(key, { ...draft, revision });
    return revision;
  }
}

function createFakeServerSync(initial: Record<string, RemoteSessionDraft> = {}) {
  const store = new Map<string, RemoteSessionDraft>(Object.entries(initial));
  const listeners = new Set<(event: SessionDraftSyncEvent) => void>();
  const pushes: Array<{ sessionId: string; input: string; revision?: number }> = [];
  const pulls: string[] = [];
  let forceConflictOnce = false;

  const adapter: ServerDraftSyncAdapter = {
    async pull(sessionId) {
      pulls.push(sessionId);
      return store.get(sessionId) ?? { sessionId, input: '', revision: 0, updatedAt: 0 };
    },
    async push(sessionId, input, revision) {
      pushes.push({ sessionId, input, revision });
      const current = store.get(sessionId) ?? { sessionId, input: '', revision: 0, updatedAt: 0 };
      if (forceConflictOnce) {
        forceConflictOnce = false;
        const bumped = { sessionId, input: 'other device', revision: current.revision + 1, updatedAt: Date.now() };
        store.set(sessionId, bumped);
        return { ok: false, conflict: true, current: bumped } satisfies PushSessionDraftResult;
      }
      if (revision !== undefined && revision !== current.revision) {
        return { ok: false, conflict: true, current } satisfies PushSessionDraftResult;
      }
      const next: RemoteSessionDraft = {
        sessionId,
        input,
        revision: current.revision + 1,
        updatedAt: Date.now(),
      };
      store.set(sessionId, next);
      return { ok: true, draft: next } satisfies PushSessionDraftResult;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };

  return {
    adapter,
    store,
    pushes,
    pulls,
    setConflictOnce() { forceConflictOnce = true; },
    emit(event: SessionDraftSyncEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

afterEach(() => {
  cleanup();
  resetComposerFreezeForTests();
  localStorage.clear();
});

test('isSyncableSessionId excludes null, empty, and browser-local draft tabs', () => {
  assert.equal(isSyncableSessionId(null), false);
  assert.equal(isSyncableSessionId(''), false);
  assert.equal(isSyncableSessionId('draft-tab:123'), false);
  assert.equal(isSyncableSessionId('session-abc'), true);
});

test('remote draft wins over stale local IndexedDB draft when opening a session', async () => {
  const repo = new MemoryRepository();
  repo.loadDelayMs = 40;
  repo.records.set(composerRouteKey({ projectId: 'proj', conversation: 'sess-1' }), {
    projectId: 'proj',
    conversation: 'sess-1',
    input: 'stale local draft',
    images: [],
    queue: [],
    revision: 1,
  });
  const server = createFakeServerSync({
    'sess-1': { sessionId: 'sess-1', input: 'typed on phone', revision: 2, updatedAt: 100 },
  });

  const view = renderHook(() => useDurableComposerDraft('proj', 'sess-1', repo, server.adapter));
  await waitFor(() => assert.equal(view.result.current.input, 'typed on phone'));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(view.result.current.input, 'typed on phone');
  assert.equal(server.pushes.length, 0);
});

test('server tombstone clears stale local draft instead of resurrecting it', async () => {
  const repo = new MemoryRepository();
  repo.loadDelayMs = 40;
  repo.records.set(composerRouteKey({ projectId: 'proj', conversation: 'sess-2' }), {
    projectId: 'proj',
    conversation: 'sess-2',
    input: 'already sent on laptop',
    images: [],
    queue: [],
    revision: 1,
  });
  const server = createFakeServerSync({
    'sess-2': { sessionId: 'sess-2', input: '', revision: 3, updatedAt: 200 },
  });

  const view = renderHook(() => useDurableComposerDraft('proj', 'sess-2', repo, server.adapter));
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(view.result.current.input, '');
  assert.equal(server.pushes.length, 0);
});

test('local edits push after debounce, retry on 409 conflict, and clear immediately on send', async () => {
  const repo = new MemoryRepository();
  const server = createFakeServerSync();

  const view = renderHook(() => useDurableComposerDraft('proj', 'sess-3', repo, server.adapter));
  await waitFor(() => assert.equal(view.result.current.ready, true));

  server.setConflictOnce();
  act(() => view.result.current.setInput('draft on desktop'));
  await waitFor(() => assert.equal(server.store.get('sess-3')?.input, 'draft on desktop'), { timeout: 2000 });
  assert.equal(server.pushes.length, 2);

  // Clearing to empty flushes immediately without waiting 400ms.
  act(() => view.result.current.setInput(''));
  await waitFor(() => assert.equal(server.store.get('sess-3')?.input, ''), { timeout: 500 });
  assert.equal(server.store.get('sess-3')?.revision, 3);
});

test('live remote update refreshes clean composer without clobbering active local edits', async () => {
  const repo = new MemoryRepository();
  const server = createFakeServerSync({
    'sess-4': { sessionId: 'sess-4', input: 'initial', revision: 1, updatedAt: 10 },
  });

  const view = renderHook(() => useDurableComposerDraft('proj', 'sess-4', repo, server.adapter));
  await waitFor(() => assert.equal(view.result.current.input, 'initial'));

  // Clean state adopts remote change announced over WebSocket.
  server.store.set('sess-4', { sessionId: 'sess-4', input: 'from tablet', revision: 2, updatedAt: 20 });
  act(() => server.emit({ kind: 'changed', sessionId: 'sess-4', revision: 2, updatedAt: 20 }));
  await waitFor(() => assert.equal(view.result.current.input, 'from tablet'));

  // Dirty local edit must not be overwritten by a concurrent remote broadcast.
  act(() => view.result.current.setInput('typing locally'));
  server.store.set('sess-4', { sessionId: 'sess-4', input: 'remote overwrite', revision: 3, updatedAt: 30 });
  act(() => server.emit({ kind: 'changed', sessionId: 'sess-4', revision: 3, updatedAt: 30 }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(view.result.current.input, 'typing locally');
});

test('browser-local draft-tab ids never pull or push to the server', async () => {
  const repo = new MemoryRepository();
  const server = createFakeServerSync();

  const view = renderHook(() => useDurableComposerDraft('proj', 'draft-tab:local-1', repo, server.adapter));
  await waitFor(() => assert.equal(view.result.current.ready, true));
  act(() => view.result.current.setInput('only on this browser'));
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.deepEqual(server.pulls, []);
  assert.deepEqual(server.pushes, []);
});
