import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { getDatabasePath } from '@/modules/database/index.js';
import type { IProvider } from '@/shared/interfaces.js';
import type {
  LLMProvider,
  ProviderChangeActiveModelInput,
  ProviderCurrentActiveModel,
  ProviderModelsCacheInfo,
  ProviderModelsDefinition,
  ProviderModelsResult,
  ProviderSessionActiveModelChange,
} from '@/shared/types.js';
import { readProviderSessionActiveModelChange, writeProviderSessionActiveModelChange } from '@/shared/utils.js';

export const PROVIDER_MODELS_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const PROVIDER_MODELS_CACHE_VERSION = 15;

type ProviderModelsServiceDependencies = { resolveProvider?: (provider: LLMProvider) => Pick<IProvider, 'models'>; cachePath?: string; legacyCachePath?: string; activeModelChangesPath?: string; now?: () => number };
type ProviderModelsOptions = { bypassCache?: boolean };
type ProviderModelsCacheEntry = { updatedAt: number; expiresAt: number; models: ProviderModelsDefinition };
type ProviderModelsCacheFile = { version: number; entries: Record<string, ProviderModelsCacheEntry> };

/**
 * The catalog cache sits beside the app database rather than under `$HOME`.
 * Container recreates reset the home directory but keep the mounted data
 * volume, so a restart opens on the catalog it last fetched instead of
 * spawning a cold runtime to rebuild one.
 */
const defaultCacheLocation = (): string => path.join(path.dirname(getDatabasePath()), 'provider-models-cache.json');

/**
 * Where the cache lived before it moved beside the database. An upgrade reads
 * it once, so the first model picker after the move opens on the catalog the
 * previous build had already fetched instead of a cold provider listing.
 */
const legacyCacheLocation = (): string => path.join(homedir(), '.gajae-app', 'provider-models-cache.json');

const hasModelOptionShape = (candidate: unknown): candidate is ProviderModelsDefinition['OPTIONS'][number] => {
  if (!candidate || typeof candidate !== 'object') return false;
  const option = candidate as ProviderModelsDefinition['OPTIONS'][number];
  return typeof option.value === 'string'
    && typeof option.label === 'string'
    && (option.description === undefined || typeof option.description === 'string')
    && (option.roles === undefined || Boolean(option.roles));
};

const hasModelsShape = (candidate: unknown): candidate is ProviderModelsDefinition => {
  if (!candidate || typeof candidate !== 'object') return false;
  const catalog = candidate as ProviderModelsDefinition;
  return typeof catalog.DEFAULT === 'string'
    && Array.isArray(catalog.OPTIONS)
    && catalog.OPTIONS.every(hasModelOptionShape)
    && (catalog.MODELS === undefined || (Array.isArray(catalog.MODELS) && catalog.MODELS.every(hasModelOptionShape)));
};

const hasCacheEntryShape = (candidate: unknown): candidate is ProviderModelsCacheEntry => {
  if (!candidate || typeof candidate !== 'object') return false;
  const entry = candidate as ProviderModelsCacheEntry;
  return typeof entry.updatedAt === 'number' && typeof entry.expiresAt === 'number' && hasModelsShape(entry.models);
};

const deserializeCache = async (fileName: string): Promise<Record<string, ProviderModelsCacheEntry>> => {
  try {
    const parsed = JSON.parse(await readFile(fileName, 'utf8')) as Partial<ProviderModelsCacheFile>;
    if (parsed.version !== PROVIDER_MODELS_CACHE_VERSION || !parsed.entries || typeof parsed.entries !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed.entries).filter(([, item]) => hasCacheEntryShape(item)));
  } catch {
    return {};
  }
};

const cacheDetails = (entry: ProviderModelsCacheEntry, source: ProviderModelsCacheInfo['source']): ProviderModelsCacheInfo => ({
  updatedAt: new Date(entry.updatedAt).toISOString(),
  expiresAt: new Date(entry.expiresAt).toISOString(),
  source,
});

export const createProviderModelsService = (dependencies: ProviderModelsServiceDependencies = {}) => {
  const locateProvider = dependencies.resolveProvider ?? providerRegistry.resolveProvider;
  const fileName = dependencies.cachePath ?? defaultCacheLocation();
  // A caller that names its own cache path (a test) must not also read the
  // cache of the machine it happens to run on.
  const legacyFileName = dependencies.legacyCachePath
    ?? (dependencies.cachePath ? undefined : legacyCacheLocation());
  const clock = dependencies.now ?? Date.now;
  const remembered = new Map<LLMProvider, ProviderModelsCacheEntry>();
  const origins = new Map<LLMProvider, 'memory' | 'disk'>();
  const fetching = new Map<LLMProvider, Promise<ProviderModelsResult>>();
  let diskRead: Promise<void> | undefined;
  let diskWasRead = false;

  const usable = (provider: LLMProvider, time: number, source: ProviderModelsCacheInfo['source']): ProviderModelsResult | undefined => {
    const entry = remembered.get(provider);
    // An aged-out entry is kept rather than dropped: it is still the last
    // catalog that was true, and serving it beats a cold provider listing.
    if (!entry || entry.expiresAt <= time) return undefined;
    return { models: entry.models, cache: cacheDetails(entry, source) };
  };

  const sourceHasChanged = async (provider: LLMProvider, entry: ProviderModelsResult): Promise<boolean> => {
    if (!Number.isFinite(Date.parse(entry.cache.updatedAt))) return false;
    try {
      const revision = await locateProvider(provider).models.getCatalogRevision?.();
      return typeof revision === 'number' && revision > Date.parse(entry.cache.updatedAt);
    } catch {
      return false;
    }
  };

  const writeCache = async (): Promise<void> => {
    try {
      // Expired entries are written too: after a long gap the next start has
      // something to answer with while a fresh catalog loads behind it.
      const entries = Object.fromEntries(remembered);
      await mkdir(path.dirname(fileName), { recursive: true });
      await writeFile(fileName, `${JSON.stringify({ version: PROVIDER_MODELS_CACHE_VERSION, entries }, null, 2)}\n`, 'utf8');
    } catch (error) {
      console.warn('Unable to persist provider models cache:', error);
    }
  };

  const readCacheOnce = async (): Promise<void> => {
    if (diskWasRead) return;
    diskRead ??= (async () => {
      for (const [key, entry] of Object.entries(await deserializeCache(fileName))) {
        remembered.set(key as LLMProvider, entry);
        origins.set(key as LLMProvider, 'disk');
      }
      // The old home directory is where every install before the move keeps
      // its catalog. Reading it here is what stops an upgrade from paying for
      // a cold listing; the adopted entries are written to the new home once.
      let adopted = false;
      if (legacyFileName && legacyFileName !== fileName) {
        for (const [key, entry] of Object.entries(await deserializeCache(legacyFileName))) {
          const provider = key as LLMProvider;
          if (remembered.has(provider)) continue;
          remembered.set(provider, entry);
          origins.set(provider, 'disk');
          adopted = true;
        }
      }
      diskWasRead = true;
      if (adopted) await writeCache();
    })().finally(() => { diskRead = undefined; });
    await diskRead;
  };

  const retrieve = (provider: LLMProvider): Promise<ProviderModelsResult> => {
    const request = locateProvider(provider).models.getSupportedModels().then(async (models) => {
      // A catalog without MODELS means the runtime did not answer (a cold or
      // stalled worker), not that nothing is available. Replacing a complete
      // catalog with it is how the picker lost most of its models until the
      // next manual reload, so the last complete answer stays authoritative.
      const previous = remembered.get(provider);
      if (models.MODELS === undefined && previous?.models.MODELS !== undefined) {
        return { models: previous.models, cache: cacheDetails(previous, origins.get(provider) ?? 'memory') };
      }
      const updatedAt = clock();
      const entry = { updatedAt, expiresAt: updatedAt + PROVIDER_MODELS_CACHE_TTL_MS, models };
      remembered.set(provider, entry);
      origins.set(provider, 'memory');
      await writeCache();
      return { models, cache: cacheDetails(entry, 'fresh') };
    }).finally(() => { fetching.delete(provider); });
    fetching.set(provider, request);
    return request;
  };

  const getProviderModels = async (provider: LLMProvider, options: ProviderModelsOptions = {}): Promise<ProviderModelsResult> => {
    if (options.bypassCache) return fetching.get(provider) ?? retrieve(provider);

    const fromMemory = usable(provider, clock(), 'memory');
    if (fromMemory && !await sourceHasChanged(provider, fromMemory)) return fromMemory;
    const inFlight = fetching.get(provider);
    if (inFlight) return inFlight;

    await readCacheOnce();
    const fromDisk = usable(provider, clock(), 'disk');
    if (fromDisk && !await sourceHasChanged(provider, fromDisk)) return fromDisk;
    // A catalog that has aged out is still a true catalog. Answer with it and
    // let the refresh run behind the answer, so a restart or a long gap costs
    // nothing on screen. Only an expired entry is used this way: a catalog
    // invalidated by a sign-in still reloads before the caller sees it.
    const expired = remembered.get(provider);
    if (expired && expired.expiresAt <= clock()) {
      void retrieve(provider).catch(() => undefined);
      return { models: expired.models, cache: cacheDetails(expired, origins.get(provider) ?? 'disk') };
    }
    return fetching.get(provider) ?? retrieve(provider);
  };

  return {
    getProviderModels,
    getCurrentActiveModel: (provider: LLMProvider, sessionId?: string): Promise<ProviderCurrentActiveModel> => locateProvider(provider).models.getCurrentActiveModel(sessionId),
    getChangedActiveModel: (provider: LLMProvider, sessionId: string): Promise<ProviderSessionActiveModelChange> => readProviderSessionActiveModelChange(provider, sessionId, { filePath: dependencies.activeModelChangesPath }),
    changeActiveModel: (provider: LLMProvider, input: ProviderChangeActiveModelInput): Promise<ProviderSessionActiveModelChange> => locateProvider(provider).models.changeActiveModel(input),
    /**
     * The model a turn runs on: the session's pin when it has one, else what
     * the request asked for. On a session's first turn an explicit request
     * becomes the pin, so the choice made before the first message survives
     * a reload and a later change of the global default; `default` pins
     * nothing and the session keeps following the app default.
     */
    async resolveResumeModel(provider: LLMProvider, sessionId: string | undefined, requestedModel?: string | null, options: { firstTurn?: boolean } = {}): Promise<string | undefined> {
      const requested = typeof requestedModel === 'string' ? requestedModel.trim() : '';
      if (!sessionId?.trim()) return requested || undefined;
      const saved = await readProviderSessionActiveModelChange(provider, sessionId, { filePath: dependencies.activeModelChangesPath });
      if (saved.supported && saved.changed && saved.model?.trim()) return saved.model.trim();
      if (options.firstTurn && requested && requested !== 'default') {
        await writeProviderSessionActiveModelChange(provider, { sessionId, model: requested }, { filePath: dependencies.activeModelChangesPath });
      }
      return requested || undefined;
    },
    /**
     * The operator's reload: forget the catalog, including the copy written to
     * disk, and read it from the provider again. A model that appeared or
     * vanished upstream shows up here without restarting the server, and the
     * fresh answer is what the cache is refilled with.
     */
    async reloadProviderModels(provider: LLMProvider): Promise<ProviderModelsResult> {
      // The previous catalog stays in memory until a complete one replaces it:
      // clearing first let a stalled runtime turn a reload into a catalog with
      // no models at all.
      fetching.delete(provider);
      return retrieve(provider);
    },
    clearCache(): void {
      remembered.clear();
      origins.clear();
      fetching.clear();
      diskRead = undefined;
      diskWasRead = false;
    },
  };
};

export const providerModelsService = createProviderModelsService();
