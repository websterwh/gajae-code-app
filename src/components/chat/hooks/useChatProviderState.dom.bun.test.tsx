import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import type { ProviderModelsDefinition } from '../../../types/app';

import { useChatProviderState } from './useChatProviderState';

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  localStorage.clear();
});

const catalog = (definition: ProviderModelsDefinition) => {
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = String(url);
    if (path.includes('/api/providers/gjc/models')) {
      return new Response(JSON.stringify({
        success: true,
        data: {
          models: definition,
          cache: { expiresAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', source: 'fresh' },
        },
      }));
    }
    return new Response(JSON.stringify({ success: true, data: {} }));
  }) as typeof globalThis.fetch;
};

const presets: ProviderModelsDefinition['OPTIONS'] = [
  { value: 'default', label: 'Current', roles: { default: 'openai-codex/gpt-6-astra' } },
  { value: 'profile:review', label: 'Review' },
];
const models: ProviderModelsDefinition['MODELS'] = [
  { value: 'openai-codex/gpt-6-astra', label: 'Astra', group: 'openai-codex' },
  { value: 'anthropic/claude-opus-5', label: 'Opus 5', group: 'anthropic' },
];

const provider = () => renderHook(() => useChatProviderState({ selectedSession: null, selectedProject: null }));

test('a model picked from the catalog survives the catalog load that follows it', async () => {
  // The composer's model control writes a raw model id, not a preset. Checking
  // the stored choice against the preset list alone discarded it and rewrote
  // the record as `default`, so every reload silently went back to the runtime
  // default model and the next new session pinned nothing.
  localStorage.setItem('gjc-model', 'anthropic/claude-opus-5');
  catalog({ DEFAULT: 'default', OPTIONS: presets, MODELS: models });

  const view = provider();

  await waitFor(() => assert.equal(view.result.current.providerModelCatalog.gjc?.MODELS?.length, 2));
  assert.equal(view.result.current.gjcModel, 'anthropic/claude-opus-5');
  assert.equal(localStorage.getItem('gjc-model'), 'anthropic/claude-opus-5');
});

test('a later catalog without MODELS (an unanswered runtime) keeps the complete list already shown', async () => {
  catalog({ DEFAULT: 'default', OPTIONS: presets, MODELS: models });
  const view = provider();
  await waitFor(() => assert.equal(view.result.current.providerModelCatalog.gjc?.MODELS?.length, 2));

  catalog({ DEFAULT: 'default', OPTIONS: presets });
  await act(async () => { await view.result.current.hardRefreshProviderModels(); });
  assert.equal(view.result.current.providerModelCatalog.gjc?.MODELS?.length, 2);

  const fewer = [models![0]!];
  catalog({ DEFAULT: 'default', OPTIONS: presets, MODELS: fewer });
  await act(async () => { await view.result.current.hardRefreshProviderModels(); });
  assert.equal(view.result.current.providerModelCatalog.gjc?.MODELS?.length, 1, 'a real answer still replaces it');
});

test('a preset selection is still accepted', async () => {
  localStorage.setItem('gjc-model', 'profile:review');
  catalog({ DEFAULT: 'default', OPTIONS: presets, MODELS: models });

  const view = provider();

  await waitFor(() => assert.equal(view.result.current.providerModelCatalog.gjc?.OPTIONS.length, 2));
  assert.equal(view.result.current.gjcModel, 'profile:review');
});

test('a stored model the catalog no longer offers falls back to the default selection', async () => {
  localStorage.setItem('gjc-model', 'anthropic/retired-model');
  catalog({ DEFAULT: 'default', OPTIONS: presets, MODELS: models });

  const view = provider();

  await waitFor(() => assert.equal(view.result.current.gjcModel, 'default'));
  assert.equal(localStorage.getItem('gjc-model'), 'default');
});

test('a catalog that reports no models at all leaves the stored choice alone', async () => {
  // No MODELS means the runtime could not be reached, and an empty list means
  // no provider is signed in. Neither is a verdict on the chosen model, and
  // discarding it there loses the choice to a transient outage.
  for (const MODELS of [undefined, []]) {
    localStorage.setItem('gjc-model', 'anthropic/claude-opus-5');
    catalog({ DEFAULT: 'default', OPTIONS: presets, ...(MODELS ? { MODELS } : {}) });

    const view = provider();

    await waitFor(() => assert.ok(view.result.current.providerModelCatalog.gjc));
    assert.equal(view.result.current.gjcModel, 'anthropic/claude-opus-5');
    assert.equal(localStorage.getItem('gjc-model'), 'anthropic/claude-opus-5');
    cleanup();
    localStorage.clear();
  }
});

for (const metadata of [{ provider: 'gjc' as const }, { __provider: 'gjc' as const }, {}]) {
  test(`changing an existing native chat model persists its session pin with metadata ${JSON.stringify(metadata)}`, async () => {
    const oldModel = 'oc-proxy/deepseek-v4.1-flash-free';
    const nextModel = 'google-antigravity/gemini-3-flash';
    const writes: Array<{ path: string; model: string }> = [];
    globalThis.fetch = (async (url: string | URL | Request, options?: RequestInit) => {
      const path = String(url);
      if (path.includes('/models')) return new Response(JSON.stringify({ success: true, data: {
        models: { DEFAULT: 'default', OPTIONS: presets, MODELS: [{ value: oldModel, label: 'DeepSeek' }, { value: nextModel, label: 'Gemini' }] },
        cache: { expiresAt: '2026-12-04T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z', source: 'fresh' },
      } }));
      if (options?.method === 'POST') {
        const { model } = JSON.parse(String(options.body)) as { model: string };
        writes.push({ path, model });
        return new Response(JSON.stringify({ success: true, data: { supported: true, changed: true, model } }));
      }
      return new Response(JSON.stringify({ success: true, data: { supported: true, changed: true, model: oldModel } }));
    }) as typeof fetch;
    const view = renderHook(() => useChatProviderState({ selectedSession: { id: 'qa-chat', ...metadata }, selectedProject: null }));
    await waitFor(() => assert.equal(view.result.current.sessionPinnedModel, oldModel));
    let change: Awaited<ReturnType<typeof view.result.current.selectProviderModel>> | undefined;
    await act(async () => { change = await view.result.current.selectProviderModel('gjc', nextModel, 'qa-chat'); });
    assert.equal(change?.scope, 'session');
    assert.deepEqual(writes, [{ path: '/api/providers/gjc/sessions/qa-chat/active-model', model: nextModel }]);
    assert.equal(view.result.current.sessionPinnedModel, nextModel);
    assert.equal(view.result.current.gjcModel, nextModel);
  });
}

test('leaving a native chat clears its pin before choosing a default for a legacy chat', async () => {
  const oldModel = 'openai-codex/gpt-6-astra';
  let writes = 0;
  globalThis.fetch = (async (url: string | URL | Request, options?: RequestInit) => {
    if (options?.method === 'POST') writes++;
    if (String(url).includes('/models')) return new Response(JSON.stringify({ success: true, data: {
      models: { DEFAULT: 'default', OPTIONS: presets, MODELS: models }, cache: { source: 'fresh' },
    } }));
    return new Response(JSON.stringify({ success: true, data: { supported: true, changed: true, model: oldModel } }));
  }) as typeof fetch;
  const view = renderHook(({ selectedSession }) => useChatProviderState({ selectedSession, selectedProject: null }), {
    initialProps: { selectedSession: { id: 'native-chat', provider: 'gjc' as 'gjc' | 'codex' } },
  });
  await waitFor(() => assert.equal(view.result.current.sessionPinnedModel, oldModel));
  view.rerender({ selectedSession: { id: 'legacy-chat', provider: 'codex' } });
  await waitFor(() => assert.equal(view.result.current.sessionPinnedModel, null));
  await act(async () => { await view.result.current.selectProviderModel('gjc', 'anthropic/claude-opus-5', 'legacy-chat'); });
  assert.equal(writes, 0);
  assert.equal(view.result.current.gjcModel, 'anthropic/claude-opus-5');
});


test('returning to the page retries an incomplete startup catalog without reloading the page', async () => {
  catalog({ DEFAULT: 'default', OPTIONS: presets });
  const view = provider();
  await waitFor(() => assert.equal(view.result.current.providerModelsLoading, false));
  assert.equal(view.result.current.providerModelCatalog.gjc?.MODELS, undefined);
  catalog({ DEFAULT: 'default', OPTIONS: presets, MODELS: models });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => assert.equal(view.result.current.providerModelCatalog.gjc?.MODELS?.length, 2));
});

test('catalog recovery preserves the session pin and the separate default for new chats', async () => {
  const pinned = 'anthropic/claude-opus-5';
  const defaultModel = 'openai-codex/gpt-6-astra';
  localStorage.setItem('gjc-model', defaultModel);
  let definition: ProviderModelsDefinition = { DEFAULT: 'default', OPTIONS: presets };
  globalThis.fetch = (async (url: string | URL | Request) => {
    if (String(url).includes('/models')) return new Response(JSON.stringify({ success: true, data: {
      models: definition, cache: { source: 'fresh' },
    } }));
    return new Response(JSON.stringify({ success: true, data: { supported: true, changed: true, model: pinned } }));
  }) as typeof fetch;
  const view = renderHook(({ selectedSession }: { selectedSession: import('../../../types/app').ProjectSession | null }) =>
    useChatProviderState({ selectedSession, selectedProject: null }), {
    initialProps: { selectedSession: { id: 'pinned-chat', provider: 'gjc' } },
  });
  await waitFor(() => {
    assert.equal(view.result.current.sessionPinnedModel, pinned);
    assert.equal(view.result.current.providerModelsLoading, false);
  });
  definition = { DEFAULT: 'default', OPTIONS: presets, MODELS: models };
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => assert.equal(view.result.current.providerModelCatalog.gjc?.MODELS?.length, 2));
  assert.equal(view.result.current.gjcModel, pinned);
  assert.equal(localStorage.getItem('gjc-model'), defaultModel);

  // An authenticated catalog may temporarily omit the model used by a session.
  definition = { DEFAULT: 'default', OPTIONS: presets, MODELS: [models[0]] };
  await act(async () => { await view.result.current.hardRefreshProviderModels(); });
  assert.equal(view.result.current.gjcModel, pinned);
  assert.equal(localStorage.getItem('gjc-model'), defaultModel);

  view.rerender({ selectedSession: null });
  await waitFor(() => assert.equal(view.result.current.sessionPinnedModel, null));
  assert.equal(view.result.current.gjcModel, defaultModel);
});

test('switching sessions never renders the previous session model while the new pin is loading', async () => {
  const pinned = 'anthropic/claude-opus-5';
  const defaultModel = 'openai-codex/gpt-6-astra';
  localStorage.setItem('gjc-model', defaultModel);
  let resolveSecondPin!: (response: Response) => void;
  const secondPin = new Promise<Response>(resolve => { resolveSecondPin = resolve; });
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = String(url);
    if (path.includes('/models')) return new Response(JSON.stringify({ success: true, data: {
      models: { DEFAULT: 'default', OPTIONS: presets, MODELS: models }, cache: { source: 'fresh' },
    } }));
    if (path.includes('/second-chat/')) return secondPin;
    return new Response(JSON.stringify({ success: true, data: { supported: true, changed: true, model: pinned } }));
  }) as typeof fetch;
  const observed: Array<{ id: string; model: string; pin: string | null }> = [];
  const view = renderHook(({ id }: { id: string }) => {
    const value = useChatProviderState({ selectedSession: { id, provider: 'gjc' }, selectedProject: null });
    observed.push({ id, model: value.gjcModel, pin: value.sessionPinnedModel });
    return value;
  }, { initialProps: { id: 'first-chat' } });
  await waitFor(() => assert.equal(view.result.current.gjcModel, pinned));
  view.rerender({ id: 'second-chat' });
  assert.deepEqual(observed.filter(value => value.id === 'second-chat')[0], {
    id: 'second-chat', model: defaultModel, pin: null,
  });
  await act(async () => { resolveSecondPin(new Response(JSON.stringify({ success: true, data: { supported: true, changed: true, model: defaultModel } }))); });
  await waitFor(() => assert.equal(view.result.current.sessionPinnedModel, defaultModel));
});
