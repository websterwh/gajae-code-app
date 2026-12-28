import assert from 'node:assert/strict';
import test from 'node:test';

import { createRestartResume, RESTART_RESUME_CONFIG_KEY, RESTART_RESUME_PROMPT } from './restart-resume.js';

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => { data.set(key, value); },
  };
}

test('records only active GJC runs with valid numeric owners and deduplicates sessions', () => {
  const store = memoryStore();
  const resume = createRestartResume({ store, isSessionAvailable: () => true, hasOwner: () => true });

  const recorded = resume.recordInterruptedRuns([
    { sessionId: 's1', provider: 'gjc', userId: 7 },
    { sessionId: 's1', provider: 'gjc', userId: 7 },
    { sessionId: 's2', provider: 'claude' as never, userId: 7 },
    { sessionId: 's3', provider: 'gjc', userId: null },
    { sessionId: 's4', provider: 'gjc', userId: '12' },
  ]);

  assert.deepEqual(
    recorded.map(({ sessionId, userId }) => ({ sessionId, userId })),
    [{ sessionId: 's1', userId: 7 }, { sessionId: 's4', userId: 12 }],
  );
  assert.ok(store.get(RESTART_RESUME_CONFIG_KEY));
});

test('holds pending state until admission, clears persisted list upfront, and dispatches once', async () => {
  const store = memoryStore();
  const dispatched: Array<{ sessionId: string; prompt: string; userId: number }> = [];
  let admit!: () => void;
  let finish!: () => void;

  const writer = createRestartResume({ store, isSessionAvailable: () => true, hasOwner: () => true });
  writer.recordInterruptedRuns([
    { sessionId: 'active-1', provider: 'gjc', userId: 3 },
    { sessionId: 'gone-2', provider: 'gjc', userId: 3 },
  ]);

  const reader = createRestartResume({
    store,
    isSessionAvailable: (id) => id === 'active-1',
    hasOwner: () => true,
  });

  const runPromise = reader.resumePendingRuns(async (sessionId, prompt, userId, _model, _effort, _images, onAdmitted) => {
    dispatched.push({ sessionId, prompt, userId });
    admit = () => onAdmitted?.();
    await new Promise<void>((resolve) => { finish = resolve; });
    return 'completed';
  });

  assert.equal(store.get(RESTART_RESUME_CONFIG_KEY), '[]', 'persisted list is cleared immediately to prevent crash loops');
  assert.equal(reader.isPending('active-1'), true);
  assert.equal(reader.isPending('gone-2'), false);
  assert.deepEqual(dispatched, [{ sessionId: 'active-1', prompt: RESTART_RESUME_PROMPT, userId: 3 }]);

  admit();
  assert.equal(reader.isPending('active-1'), false, 'pending guard releases once the resumed run is admitted');
  finish();
  assert.deepEqual(await runPromise, ['active-1']);
});

test('releases pending guard even when dispatch throws', async () => {
  const store = memoryStore();
  const resume = createRestartResume({ store, isSessionAvailable: () => true, hasOwner: () => true });
  resume.recordInterruptedRuns([{ sessionId: 'boom-1', provider: 'gjc', userId: 5 }]);

  await resume.resumePendingRuns(async () => {
    throw new Error('worker failed');
  });

  assert.equal(resume.isPending('boom-1'), false);
});
