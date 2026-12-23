import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createProviderModelsService,
  PROVIDER_MODELS_CACHE_TTL_MS,
} from '@/modules/providers/services/provider-models.service.js';
import type {
  ProviderChangeActiveModelInput,
  LLMProvider,
  ProviderCurrentActiveModel,
  ProviderModelsDefinition,
  ProviderSessionActiveModelChange,
} from '@/shared/types.js';
import { writeProviderSessionActiveModelChange } from '@/shared/utils.js';

const createModels = (value: string): ProviderModelsDefinition => ({
  OPTIONS: [{ value, label: value }],
  DEFAULT: value,
});

const createCurrentActiveModel = (model: string): ProviderCurrentActiveModel => ({
  model,
});

const createSessionActiveModelChange = (
  provider: LLMProvider,
  input: ProviderChangeActiveModelInput,
): ProviderSessionActiveModelChange => ({
  provider,
  sessionId: input.sessionId,
  supported: true,
  changed: true,
  model: input.model,
});

const createEphemeralCachePath = (): string => path.join(
  os.tmpdir(),
  `provider-model-cache-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`,
);

test('provider models service delegates to the resolved provider model adapter', async () => {
  const calls: LLMProvider[] = [];
  const service = createProviderModelsService({
    cachePath: createEphemeralCachePath(),
    resolveProvider: (provider) => {
      calls.push(provider);
      return {
        models: {
          getSupportedModels: async () => createModels(`${provider}-models`),
          getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active`),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      };
    },
  });

  const models = await service.getProviderModels('gjc', { bypassCache: true });

  assert.deepEqual(calls, ['gjc']);
  assert.equal(models.models.DEFAULT, 'gjc-models');
  assert.equal(models.cache.source, 'fresh');
});

test('provider models service returns each provider adapter result without rewriting it', async () => {
  const expectedModels: ProviderModelsDefinition = {
    OPTIONS: [
      { value: 'cursor-a', label: 'Cursor A' },
      { value: 'cursor-b', label: 'Cursor B' },
    ],
    DEFAULT: 'cursor-b',
  };

  const service = createProviderModelsService({
    cachePath: createEphemeralCachePath(),
    resolveProvider: () => ({
      models: {
        getSupportedModels: async () => expectedModels,
        getCurrentActiveModel: async () => createCurrentActiveModel('gjc-active'),
        changeActiveModel: async (input) => createSessionActiveModelChange('gjc', input),
      },
    }),
  });

  const models = await service.getProviderModels('gjc', { bypassCache: true });

  assert.deepEqual(models.models, expectedModels);
});

test('provider models are cached for the three-day ttl', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-ttl-'));
  let currentTime = 1_000;
  let loadCount = 0;

  try {
    const service = createProviderModelsService({
      cachePath: path.join(tempRoot, 'models-cache.json'),
      now: () => currentTime,
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => {
            loadCount += 1;
            return createModels(`${provider}-${loadCount}`);
          },
          getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active`),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });

    const first = await service.getProviderModels('gjc');
    const cached = await service.getProviderModels('gjc');
    assert.equal(loadCount, 1);
    assert.equal(cached.models.DEFAULT, first.models.DEFAULT);
    assert.equal(cached.cache.source, 'memory');

    currentTime += PROVIDER_MODELS_CACHE_TTL_MS - 1;
    await service.getProviderModels('gjc');
    assert.equal(loadCount, 1);

    // Past the TTL the aged catalog is answered at once and the refresh runs
    // behind it, so a restart never makes the picker wait on a cold listing.
    currentTime += 2;
    const stale = await service.getProviderModels('gjc');
    assert.equal(stale.models.DEFAULT, 'gjc-1');
    assert.equal(stale.cache.source, 'memory');

    const refreshed = await service.getProviderModels('gjc');
    assert.equal(loadCount, 2);
    assert.equal(refreshed.models.DEFAULT, 'gjc-2');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('provider models are cached for the three-day ttl when bypassCache is false', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-claude-direct-'));
  let loadCount = 0;

  try {
    const service = createProviderModelsService({
      cachePath: path.join(tempRoot, 'models-cache.json'),
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => {
            loadCount += 1;
            return createModels(`${provider}-${loadCount}`);
          },
          getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active`),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });

    const first = await service.getProviderModels('gjc');
    const second = await service.getProviderModels('gjc');

    assert.equal(loadCount, 1);
    assert.equal(first.models.DEFAULT, 'gjc-1');
    assert.equal(second.models.DEFAULT, 'gjc-1');
    assert.equal(second.cache.source, 'memory');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('provider model cache is persisted across service instances', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-file-'));
  const cachePath = path.join(tempRoot, 'models-cache.json');

  try {
    const writer = createProviderModelsService({
      cachePath,
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => createModels('gjc-cached'),
          getCurrentActiveModel: async () => createCurrentActiveModel('gjc-active'),
          changeActiveModel: async (input) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });
    await writer.getProviderModels('gjc');

    const reader = createProviderModelsService({
      cachePath,
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => {
            throw new Error('loader should not be called for persisted cache hits');
          },
          getCurrentActiveModel: async () => createCurrentActiveModel('gjc-active'),
          changeActiveModel: async (input) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });
    const models = await reader.getProviderModels('gjc');
    assert.equal(models.models.DEFAULT, 'gjc-cached');
    assert.equal(models.cache.source, 'disk');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('the default catalog cache lives beside the app database', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-database-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tempRoot, 'data', 'auth.db');

  try {
    const service = createProviderModelsService({
      // The default legacy path is the real $HOME, which this test has no claim
      // on; the subject here is only where the primary cache is written.
      legacyCachePath: path.join(tempRoot, 'absent', 'provider-models-cache.json'),
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => createModels('beside-database'),
          getCurrentActiveModel: async () => createCurrentActiveModel('gjc-active'),
          changeActiveModel: async (input) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });
    await service.getProviderModels('gjc');

    // A container recreate resets $HOME but keeps the mounted database volume,
    // so the cache has to live with the database, not with the home directory.
    const persisted = JSON.parse(await readFile(path.join(tempRoot, 'data', 'provider-models-cache.json'), 'utf8'));
    assert.equal(persisted.entries.gjc.models.DEFAULT, 'beside-database');
  } finally {
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('provider model cache rebuilds the prior schema and persists provider variants and the default', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-version-'));
  const cachePath = path.join(tempRoot, 'models-cache.json');
  const now = 1_000;
  let loads = 0;
  const expected: ProviderModelsDefinition = {
    DEFAULT: 'default',
    OPTIONS: [{ value: 'default', label: 'Current', roles: { default: 'openai-codex/gpt-6-astra:xhigh' } }],
    MODELS: [
      { value: 'cliproxy/gpt-6-astra', label: 'Proxy Astra', group: 'cliproxy', effort: { values: [{ value: 'high' }] } },
      { value: 'openai-codex/gpt-6-astra', label: 'Codex Astra', group: 'openai-codex', effort: { default: 'xhigh', values: [{ value: 'xhigh' }] } },
    ],
  };

  try {
    await writeFile(cachePath, JSON.stringify({
      version: 14,
      entries: {
        gjc: {
          updatedAt: now,
          expiresAt: now + PROVIDER_MODELS_CACHE_TTL_MS,
          models: createModels('canonical-collapsed'),
        },
      },
    }), 'utf8');
    const dependencies = {
      cachePath,
      now: () => now,
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => {
            loads += 1;
            return expected;
          },
          getCurrentActiveModel: async () => createCurrentActiveModel('gjc-active'),
          changeActiveModel: async (input: ProviderChangeActiveModelInput) => createSessionActiveModelChange('gjc', input),
        },
      }),
    };
    const service = createProviderModelsService(dependencies);

    const result = await service.getProviderModels('gjc');
    assert.equal(loads, 1);
    assert.deepEqual(result.models, expected);
    assert.equal(result.cache.source, 'fresh');
    const memory = await service.getProviderModels('gjc');
    assert.deepEqual(memory.models, expected);
    assert.equal(memory.cache.source, 'memory');

    const persisted = JSON.parse(await readFile(cachePath, 'utf8'));
    assert.equal(persisted.version, 15);
    assert.deepEqual(persisted.entries.gjc.models, expected);
    const restarted = await createProviderModelsService(dependencies).getProviderModels('gjc');
    assert.deepEqual(restarted.models, expected);
    assert.equal(restarted.cache.source, 'disk');
    assert.equal(loads, 1);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('concurrent provider model requests share one load operation', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-pending-'));
  let loadCount = 0;

  try {
    const service = createProviderModelsService({
      cachePath: path.join(tempRoot, 'models-cache.json'),
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => {
            loadCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 20));
            return createModels('gjc-cached');
          },
          getCurrentActiveModel: async () => createCurrentActiveModel('gjc-active'),
          changeActiveModel: async (input) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });

    const [first, second] = await Promise.all([
      service.getProviderModels('gjc'),
      service.getProviderModels('gjc'),
    ]);

    assert.equal(loadCount, 1);
    assert.equal(first.models.DEFAULT, 'gjc-cached');
    assert.equal(second.models.DEFAULT, 'gjc-cached');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('bypassCache forces a fresh provider fetch and updates cache metadata', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-refresh-'));
  let currentTime = 1_000;
  let loadCount = 0;

  try {
    const service = createProviderModelsService({
      cachePath: path.join(tempRoot, 'models-cache.json'),
      now: () => currentTime,
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => {
            loadCount += 1;
            return createModels(`${provider}-${loadCount}`);
          },
          getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active-${loadCount}`),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });

    const first = await service.getProviderModels('gjc');
    currentTime += 50;
    const refreshed = await service.getProviderModels('gjc', { bypassCache: true });

    assert.equal(first.models.DEFAULT, 'gjc-1');
    assert.equal(refreshed.models.DEFAULT, 'gjc-2');
    assert.equal(refreshed.cache.source, 'fresh');
    assert.notEqual(refreshed.cache.updatedAt, first.cache.updatedAt);
    assert.equal(loadCount, 2);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('a degraded refresh without MODELS never replaces a complete catalog, including on reload', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-degraded-'));
  const complete: ProviderModelsDefinition = {
    ...createModels('default'),
    MODELS: [{ value: 'anthropic/a', label: 'A' }, { value: 'nvidia/b', label: 'B' }],
  };
  const answers: ProviderModelsDefinition[] = [complete, createModels('default'), createModels('default')];

  try {
    const service = createProviderModelsService({
      cachePath: path.join(tempRoot, 'models-cache.json'),
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => answers.shift() ?? complete,
          getCurrentActiveModel: async () => createCurrentActiveModel('m'),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });

    assert.equal((await service.getProviderModels('gjc')).models.MODELS?.length, 2);
    const bypassed = await service.getProviderModels('gjc', { bypassCache: true });
    assert.equal(bypassed.models.MODELS?.length, 2, 'a runtime that did not answer keeps the previous models');
    const reloaded = await service.reloadProviderModels('gjc');
    assert.equal(reloaded.models.MODELS?.length, 2, 'a stalled reload does not wipe the catalog');
    assert.equal((await service.getProviderModels('gjc')).models.MODELS?.length, 2);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('reload replaces the catalog with a complete fresh answer', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-reload-'));
  let loads = 0;
  try {
    const service = createProviderModelsService({
      cachePath: path.join(tempRoot, 'models-cache.json'),
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => {
            loads += 1;
            return { ...createModels(`v${loads}`), MODELS: [{ value: `p/m${loads}`, label: 'm' }] };
          },
          getCurrentActiveModel: async () => createCurrentActiveModel('m'),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });
    await service.getProviderModels('gjc');
    const reloaded = await service.reloadProviderModels('gjc');
    assert.equal(reloaded.models.DEFAULT, 'v2');
    assert.equal(reloaded.cache.source, 'fresh');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('provider models service delegates current active model lookups to the provider adapter', async () => {
  const calls: Array<{ provider: LLMProvider; sessionId?: string }> = [];
  const service = createProviderModelsService({
    resolveProvider: (provider) => ({
      models: {
        getSupportedModels: async () => createModels(`${provider}-models`),
        getCurrentActiveModel: async (sessionId) => {
          calls.push({ provider, sessionId });
          return createCurrentActiveModel(`${provider}-${sessionId}`);
        },
        changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
      },
    }),
  });

  const activeModel = await service.getCurrentActiveModel('gjc', 'session-123');

  assert.deepEqual(calls, [{ provider: 'gjc', sessionId: 'session-123' }]);
  assert.equal(activeModel.model, 'gjc-session-123');
});

test('provider models service delegates active model change requests to the provider adapter', async () => {
  const calls: Array<{ provider: LLMProvider; input: ProviderChangeActiveModelInput }> = [];
  const service = createProviderModelsService({
    resolveProvider: (provider) => ({
      models: {
        getSupportedModels: async () => createModels(`${provider}-models`),
        getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active`),
        changeActiveModel: async (input) => {
          calls.push({ provider, input });
          return createSessionActiveModelChange(provider, input);
        },
      },
    }),
  });

  const changedModel = await service.changeActiveModel('gjc', {
    sessionId: 'session-123',
    model: 'opus',
  });

  assert.deepEqual(calls, [{
    provider: 'gjc',
    input: {
      sessionId: 'session-123',
      model: 'opus',
    },
  }]);
  assert.equal(changedModel.changed, true);
  assert.equal(changedModel.model, 'opus');
});

test('resolveResumeModel prefers a stored changed model over the requested one', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-change-'));
  const activeModelChangesPath = path.join(tempRoot, 'session-model-changes.json');

  try {
    const service = createProviderModelsService({
      activeModelChangesPath,
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => createModels(`${provider}-models`),
          getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active`),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });

    await writeProviderSessionActiveModelChange('gjc', {
      sessionId: 'session-456',
      model: 'composer-2',
    }, {
      filePath: activeModelChangesPath,
    });

    const model = await service.resolveResumeModel('gjc', 'session-456', 'composer-2-fast');
    assert.equal(model, 'composer-2');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('an explicit model on the first turn becomes the session pin; default pins nothing', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-first-turn-'));
  const activeModelChangesPath = path.join(tempRoot, 'session-model-changes.json');

  try {
    const service = createProviderModelsService({
      activeModelChangesPath,
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => createModels(`${provider}-models`),
          getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active`),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });

    // First turn with an explicit model: pinned, and a later turn asking for
    // something else (the global default moved on) still gets the pin.
    assert.equal(await service.resolveResumeModel('gjc', 'session-first', 'openai-codex/gpt-5.6-terra', { firstTurn: true }), 'openai-codex/gpt-5.6-terra');
    const pinned = await service.getChangedActiveModel('gjc', 'session-first');
    assert.equal(pinned.changed, true);
    assert.equal(pinned.model, 'openai-codex/gpt-5.6-terra');
    assert.equal(await service.resolveResumeModel('gjc', 'session-first', 'default'), 'openai-codex/gpt-5.6-terra');

    // First turn on the app default: nothing pinned, the session keeps following it.
    assert.equal(await service.resolveResumeModel('gjc', 'session-default', 'default', { firstTurn: true }), 'default');
    assert.equal((await service.getChangedActiveModel('gjc', 'session-default')).changed, false);

    // Not the first turn: an explicit request runs but does not pin.
    assert.equal(await service.resolveResumeModel('gjc', 'session-later', 'zai/glm-5.3'), 'zai/glm-5.3');
    assert.equal((await service.getChangedActiveModel('gjc', 'session-later')).changed, false);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('a session that pinned a model reports it, so the picker can show what will run', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-read-'));
  const activeModelChangesPath = path.join(tempRoot, 'session-model-changes.json');

  try {
    const service = createProviderModelsService({
      activeModelChangesPath,
      resolveProvider: (provider) => ({
        models: {
          getSupportedModels: async () => createModels(`${provider}-models`),
          getCurrentActiveModel: async () => createCurrentActiveModel(`${provider}-active`),
          changeActiveModel: async (input) => createSessionActiveModelChange(provider, input),
        },
      }),
    });

    await writeProviderSessionActiveModelChange('gjc', {
      sessionId: 'session-pinned',
      model: 'composer-2',
    }, {
      filePath: activeModelChangesPath,
    });

    const pinned = await service.getChangedActiveModel('gjc', 'session-pinned');
    assert.equal(pinned.changed, true);
    assert.equal(pinned.model, 'composer-2');

    // A session that never pinned one must not inherit another session's choice.
    const untouched = await service.getChangedActiveModel('gjc', 'session-untouched');
    assert.equal(untouched.changed, false);
    assert.equal(untouched.model, null);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('a catalog whose sources changed is refetched instead of served stale', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-revision-'));
  const cachePath = path.join(tempRoot, 'cache.json');

  try {
    let revision = 1_000;
    let catalog = 'first';
    let reads = 0;
    const service = createProviderModelsService({
      cachePath,
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => {
            reads += 1;
            return createModels(catalog);
          },
          getCatalogRevision: async () => revision,
          getCurrentActiveModel: async () => createCurrentActiveModel('active'),
          changeActiveModel: async (input: ProviderChangeActiveModelInput) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });

    const first = await service.getProviderModels('gjc');
    assert.equal(first.models.DEFAULT, 'first');
    assert.equal(reads, 1);

    // Same revision: the cache still answers.
    await service.getProviderModels('gjc');
    assert.equal(reads, 1);

    // The sources changed after the entry was cached, so the TTL must not win.
    catalog = 'second';
    revision = Date.now() + 60_000;
    const afterEdit = await service.getProviderModels('gjc');
    assert.equal(afterEdit.models.DEFAULT, 'second');
    assert.equal(reads, 2);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('an expired catalog on disk is served while a fresh one loads behind it', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-expired-'));
  const cachePath = path.join(tempRoot, 'models-cache.json');
  const now = 10 * PROVIDER_MODELS_CACHE_TTL_MS;
  let loads = 0;

  try {
    await writeFile(cachePath, JSON.stringify({
      version: 15,
      entries: {
        gjc: { updatedAt: 1_000, expiresAt: 2_000, models: createModels('aged-catalog') },
      },
    }), 'utf8');
    const service = createProviderModelsService({
      cachePath,
      legacyCachePath: path.join(tempRoot, 'no-legacy.json'),
      now: () => now,
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => {
            loads += 1;
            return createModels('fresh-catalog');
          },
          getCurrentActiveModel: async () => createCurrentActiveModel('active'),
          changeActiveModel: async (input: ProviderChangeActiveModelInput) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });

    const aged = await service.getProviderModels('gjc');
    assert.equal(aged.models.DEFAULT, 'aged-catalog');
    assert.equal(aged.cache.source, 'disk');

    // The request behind the answer replaces it.
    const fresh = await service.getProviderModels('gjc');
    assert.equal(fresh.models.DEFAULT, 'fresh-catalog');
    assert.equal(loads, 1);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('an upgrade adopts the catalog left beside the old home directory', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-cache-legacy-'));
  const cachePath = path.join(tempRoot, 'data', 'provider-models-cache.json');
  const legacyCachePath = path.join(tempRoot, 'home', '.gajae-app', 'provider-models-cache.json');
  const now = 1_000;
  let loads = 0;

  try {
    await mkdir(path.dirname(legacyCachePath), { recursive: true });
    await writeFile(legacyCachePath, JSON.stringify({
      version: 15,
      entries: {
        gjc: { updatedAt: now, expiresAt: now + PROVIDER_MODELS_CACHE_TTL_MS, models: createModels('from-old-home') },
      },
    }), 'utf8');
    const service = createProviderModelsService({
      cachePath,
      legacyCachePath,
      now: () => now + 1,
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => {
            loads += 1;
            return createModels('network-catalog');
          },
          getCurrentActiveModel: async () => createCurrentActiveModel('active'),
          changeActiveModel: async (input: ProviderChangeActiveModelInput) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });

    const models = await service.getProviderModels('gjc');
    assert.equal(models.models.DEFAULT, 'from-old-home');
    assert.equal(models.cache.source, 'disk');
    assert.equal(loads, 0);

    // Adopting writes the entry to the new location, so the next start does
    // not need the old file at all.
    const moved = JSON.parse(await readFile(cachePath, 'utf8'));
    assert.equal(moved.entries.gjc.models.DEFAULT, 'from-old-home');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('a provider without a revision keeps plain TTL caching', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'provider-model-no-revision-'));
  const cachePath = path.join(tempRoot, 'cache.json');

  try {
    let reads = 0;
    const service = createProviderModelsService({
      cachePath,
      resolveProvider: () => ({
        models: {
          getSupportedModels: async () => {
            reads += 1;
            return createModels('network-catalog');
          },
          getCurrentActiveModel: async () => createCurrentActiveModel('active'),
          changeActiveModel: async (input: ProviderChangeActiveModelInput) => createSessionActiveModelChange('gjc', input),
        },
      }),
    });

    await service.getProviderModels('gjc');
    await service.getProviderModels('gjc');
    assert.equal(reads, 1);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
