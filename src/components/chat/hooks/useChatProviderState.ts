import { useCallback, useEffect, useRef, useState } from 'react';

import { useResumeSignal } from '../../../hooks/useResumeSignal';
import { authenticatedFetch } from '../../../utils/api';
import type {
  LLMProvider,
  Project,
  ProjectSession,
  ProviderModelsCacheInfo,
  ProviderModelsDefinition,
} from '../../../types/app';
import type { PendingPermissionRequest, PermissionMode } from '../types/types';

const GJC_PROVIDER: LLMProvider = 'gjc';
const DEFAULT_GJC_MODEL = 'default';
const DEFAULT_PERMISSION_MODE: PermissionMode = 'default';
const MODEL_RECOVERY_INTERVAL_MS = 10_000;

interface UseChatProviderStateArgs { selectedSession: ProjectSession | null; selectedProject: Project | null; }
type ProviderModelsApiResponse = { success?: boolean; data?: { models?: ProviderModelsDefinition; cache?: ProviderModelsCacheInfo; }; };
type ChangeActiveModelApiResponse = { success?: boolean; data?: { supported?: boolean; changed?: boolean; model?: string | null; }; };

const savedModel = () => localStorage.getItem('gjc-model') || DEFAULT_GJC_MODEL;

function activeModelPath(sessionId: string) {
  return `/api/providers/gjc/sessions/${encodeURIComponent(sessionId)}/active-model`;
}

/**
 * Whether a catalog still offers a remembered selection.
 *
 * The composer's model control writes either a preset from `OPTIONS` or a raw
 * model id from `MODELS`, so both lists decide. Checking `OPTIONS` alone threw
 * every raw model pick away and rewrote the record as `default`, which is how
 * a chosen model quietly became "current configuration" on the next load.
 *
 * A catalog with no `MODELS` is an unreachable runtime, and an empty one is
 * "no provider signed in". Neither is a verdict on the chosen model, so the
 * selection stands until a catalog that knows its models contradicts it.
 */
function catalogOffers(definition: ProviderModelsDefinition, candidate: string | null): candidate is string {
  if (!candidate) return false;
  if (definition.OPTIONS.some(({ value }) => value === candidate)) return true;
  const models = definition.MODELS;
  if (!models || models.length === 0) return true;
  return models.some(({ value }) => value === candidate);
}

export function useChatProviderState({ selectedSession, selectedProject: _selectedProject }: UseChatProviderStateArgs) {
  const [defaultModel, setDefaultModel] = useState(savedModel);
  const [sessionPin, setSessionPin] = useState<{ sessionId: string; model: string } | null>(null);
  const sessionProvider = selectedSession?.__provider ?? selectedSession?.provider;
  const activeSessionId = !sessionProvider || sessionProvider === GJC_PROVIDER ? selectedSession?.id?.trim() : undefined;
  const sessionPinnedModel = sessionPin && sessionPin.sessionId === activeSessionId ? sessionPin.model : null;
  const [pendingPermissionRequests, setPendingPermissionRequests] = useState<PendingPermissionRequest[]>([]);
  const [providerModelCatalog, setProviderModelCatalog] = useState<Partial<Record<LLMProvider, ProviderModelsDefinition>>>({});
  const catalogRef = useRef(providerModelCatalog);
  catalogRef.current = providerModelCatalog;
  const [providerModelCacheCatalog, setProviderModelCacheCatalog] = useState<Partial<Record<LLMProvider, ProviderModelsCacheInfo>>>({});
  const [providerModelsLoading, setProviderModelsLoading] = useState(true);
  const [providerModelsRefreshing, setProviderModelsRefreshing] = useState(false);
  const latestModelsRequest = useRef(0);

  const setGjcModel = useCallback((nextModel: string) => {
    localStorage.setItem('gjc-model', nextModel);
    setDefaultModel(nextModel);
  }, []);

  useEffect(() => {
    const sessionId = activeSessionId;
    setSessionPin(null);
    if (!sessionId) return undefined;

    let disposed = false;

    const loadSessionChoice = async () => {
      try {
        const response = await authenticatedFetch(activeModelPath(sessionId));
        if (disposed || !response.ok) return;

        const result = (await response.json()) as ChangeActiveModelApiResponse;
        if (disposed || !result.success) return;

        const pin = result.data?.supported && result.data.changed
          ? result.data.model?.trim() || ''
          : '';
        setSessionPin(pin ? { sessionId, model: pin } : null);
      } catch {
        // The server remains authoritative when this display-only request fails.
      }
    };

    void loadSessionChoice();
    return () => { disposed = true; };
  }, [activeSessionId]);

  const loadProviderModels = useCallback(async (bypassCache = false) => {
    const requestNumber = latestModelsRequest.current + 1;
    latestModelsRequest.current = requestNumber;
    if (bypassCache) setProviderModelsRefreshing(true);
    else setProviderModelsLoading(true);

    try {
      const url = bypassCache
        ? '/api/providers/gjc/models?bypassCache=true'
        : '/api/providers/gjc/models';
      const response = await authenticatedFetch(url);
      const result = (await response.json()) as ProviderModelsApiResponse;
      const definition = result.data?.models;
      const cache = result.data?.cache;
      if (latestModelsRequest.current !== requestNumber || !result.success || !definition || !cache) return;

      // A catalog without MODELS is an unanswered runtime, not "no models".
      // It must not replace a list this page already holds; the recovery
      // effect below keeps retrying until a complete answer arrives.
      if (definition.MODELS === undefined && catalogRef.current.gjc?.MODELS !== undefined) return;
      setProviderModelCatalog({ gjc: definition });
      setProviderModelCacheCatalog({ gjc: cache });
      // Catalog validation applies to the browser-wide default only. An
      // existing session's server-confirmed pin remains authoritative even
      // if it is absent from the current catalog.
      setDefaultModel((current) => {
        const stored = localStorage.getItem('gjc-model');
        const selected = catalogOffers(definition, stored)
          ? stored
          : catalogOffers(definition, current)
            ? current
            : definition.DEFAULT;
        if (stored !== selected) localStorage.setItem('gjc-model', selected);
        return selected;
      });
    } catch (error) {
      console.error('Error loading GJC models:', error);
    } finally {
      if (latestModelsRequest.current === requestNumber) {
        setProviderModelsLoading(false);
        setProviderModelsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadProviderModels();
  }, [loadProviderModels]);

  // A cold worker can answer with presets only (MODELS absent), or fail
  // the first request entirely. Retry while visible without requiring F5.
  // An explicit empty MODELS array is a valid signed-out catalog.
  useEffect(() => {
    if (providerModelsLoading || providerModelsRefreshing || providerModelCatalog.gjc?.MODELS !== undefined) return;
    const retry = () => {
      if (document.visibilityState !== 'hidden') void loadProviderModels(true);
    };
    const timer = window.setTimeout(retry, MODEL_RECOVERY_INTERVAL_MS);
    window.addEventListener('focus', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [providerModelsLoading, providerModelsRefreshing, providerModelCatalog, loadProviderModels]);

  // The sidebar's reload re-reads the catalog on the server. Listening for it
  // here is what makes the model pickers show the same list without a page
  // reload, which is otherwise the only way this hook learns of a change.
  useEffect(() => {
    const onReloaded = () => { void loadProviderModels(true); };
    window.addEventListener('gajae:models-reloaded', onReloaded);
    return () => window.removeEventListener('gajae:models-reloaded', onReloaded);
  }, [loadProviderModels]);

  // A page left open for hours holds whatever the server knew when it loaded.
  // The cached read is cheap (memory, no worker round trip), so coming back
  // re-reads it and picks up a catalog the server refreshed meanwhile.
  useResumeSignal(() => { void loadProviderModels(); });

  const hardRefreshProviderModels = useCallback(() => loadProviderModels(true), [loadProviderModels]);
  const selectProviderModel = useCallback(async (targetProvider: LLMProvider, model: string, sessionId?: string | null) => {
    if (targetProvider !== GJC_PROVIDER) throw new Error('Only GJC models can be selected.');

    const targetSession = typeof sessionId === 'string' ? sessionId.trim() : '';
    const sessionProvider = selectedSession?.__provider ?? selectedSession?.provider;
    const mustChangeDefault = !targetSession
      || (selectedSession?.id === targetSession && sessionProvider !== undefined && sessionProvider !== GJC_PROVIDER);
    if (mustChangeDefault) {
      setGjcModel(model);
      return { scope: 'default' as const, changed: false, model };
    }

    const response = await authenticatedFetch(activeModelPath(targetSession), {
      method: 'POST',
      body: JSON.stringify({ model }),
    });
    const result = (await response.json()) as ChangeActiveModelApiResponse;
    if (!response.ok || !result.success || !result.data?.supported) {
      throw new Error('Unable to change the active GJC model for this session.');
    }

    const activeModel = result.data.model || model;
    setGjcModel(model);
    setSessionPin({ sessionId: targetSession, model: activeModel });
    return { scope: 'session' as const, changed: result.data.changed === true, model: activeModel };
  }, [selectedSession, setGjcModel]);

  return {
    provider: GJC_PROVIDER,
    gjcModel: sessionPinnedModel || defaultModel,
    sessionPinnedModel,
    setGjcModel,
    permissionMode: DEFAULT_PERMISSION_MODE,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    providerModelCatalog,
    providerModelCacheCatalog,
    providerModelsLoading,
    providerModelsRefreshing,
    hardRefreshProviderModels,
    selectProviderModel,
  };
}
