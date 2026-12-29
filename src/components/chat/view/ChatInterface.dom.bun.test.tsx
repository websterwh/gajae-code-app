import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { useMemo, useState } from 'react';
import { I18nextProvider } from 'react-i18next';

import { AuthProvider } from '../../auth/context/AuthContext';
import { WebSocketProvider } from '../../../contexts/WebSocketContext';
import english from '../../../i18n/locales/en/chat.json';
import { cancelComposerFreeze, prepareComposerFreeze, resetComposerFreezeForTests } from '../../../shared/composerFreeze';
import { useSessionStore } from '../../../stores/useSessionStore';
import { browserComposerDraftRepository, composerRouteKey, type StoredComposerDraft } from '../utils/composerDraftStorage';

import ChatInterface from './ChatInterface';

const originalFetch = globalThis.fetch;
const originalSocket = globalThis.WebSocket;
const originalIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
const originalRepository = { ...browserComposerDraftRepository };
const i18n = createInstance();
await i18n.init({ lng: 'en', resources: { en: { chat: english } } });
let client: QueryClient;
afterEach(() => {
  cleanup(); client?.clear(); resetComposerFreezeForTests(); localStorage.clear();
  globalThis.fetch = originalFetch; globalThis.WebSocket = originalSocket;
  Object.assign(browserComposerDraftRepository, originalRepository);
  if (originalIndexedDB) Object.defineProperty(globalThis, 'indexedDB', originalIndexedDB); else Reflect.deleteProperty(globalThis, 'indexedDB');
});

test('actual ChatInterface passes the hook freeze state through its composer surface to native buttons', async () => {
  resetComposerFreezeForTests(); localStorage.clear();
  // Repository seam only: this test verifies the actual parent/child tree, not
  // IndexedDB implementation or native installation authority.
  const records = new Map<string, StoredComposerDraft>();
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {} });
  browserComposerDraftRepository.load = async (route) => records.get(composerRouteKey(route)) ?? null;
  browserComposerDraftRepository.save = async (draft, revision) => { records.set(composerRouteKey(draft), { ...draft, revision: revision + 1 }); return revision + 1; };
  class Socket {
    static OPEN = 1; readyState = 0; onopen = null; onclose = null; onmessage = null; onerror = null;
    close() { this.readyState = 3; }
    send() { assert.fail('no socket send should be accepted in this fixture'); }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  globalThis.fetch = async (url) => {
    const path = String(url);
    const body = path.endsWith('/api/auth/user') ? { user: { id: 'owner', username: 'owner' } }
      : path.endsWith('/permissions') ? { data: { projectId: 'project', mode: 'ask', allowAlways: [] } }
        : path.includes('/api/voice/health') ? { configured: true }
          : path.includes('/files') ? [] : {};
    return new Response(JSON.stringify(body));
  };
  localStorage.setItem('uiPreferences', JSON.stringify({ voiceEnabled: true }));
  localStorage.setItem('voiceConfig', JSON.stringify({ baseUrl: 'https://voice.fixture/v1' }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  function App() {
    return <ChatInterface selectedProject={{ projectId: 'project', fullPath: '/fixture', displayName: 'Project', origin: 'explicit' }}
      selectedSession={null} ws={null} sendMessage={() => false} sessionStore={useSessionStore()} />;
  }
  const view = render(<QueryClientProvider client={client}><I18nextProvider i18n={i18n}><AuthProvider><WebSocketProvider><App /></WebSocketProvider></AuthProvider></I18nextProvider></QueryClientProvider>);
  const textarea = await view.findByRole('textbox');
  fireEvent.change(textarea, { target: { value: 'keep actual parent draft' } });
  await waitFor(() => assert.equal(records.get(JSON.stringify(['project', null]))?.input, 'keep actual parent draft'));
  const send = view.getByRole('button', { name: english.input.send });
  assert.equal(send.hasAttribute('disabled'), false);
  await act(async () => {
    const receipt = await prepareComposerFreeze({ token: 'parent', epoch: 1, ttlMs: 2000 });
    assert.equal(receipt.installerAuthority, false);
  });
  assert.equal(send.hasAttribute('disabled'), true);
  assert.equal(view.getByRole('button', { name: english.input.attachImages }).hasAttribute('disabled'), true);
  assert.equal(view.getByRole('button', { name: english.voice.input }).hasAttribute('disabled'), true);
  act(() => { cancelComposerFreeze({ token: 'parent', epoch: 1 }); });
  assert.equal(send.hasAttribute('disabled'), false);
  assert.equal((textarea as HTMLTextAreaElement).value, 'keep actual parent draft');
});

/*
 * The effort the composer shows is what the next message runs with, so the
 * control has to open on the level this browser last chose instead of
 * announcing "Default" after every reload.
 */
const modelCatalog = {
  success: true,
  data: {
    models: {
      DEFAULT: 'default',
      OPTIONS: [{ value: 'default', label: 'Current', roles: { default: 'openai-codex/gpt-6-astra' } }],
      MODELS: [{
        value: 'openai-codex/gpt-6-astra', label: 'Astra', group: 'openai-codex',
        effort: { default: 'medium', values: [{ value: 'low' }, { value: 'high' }] },
      }],
    },
    cache: { expiresAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', source: 'fresh' },
  },
};

type SessionLandingHarness = { selectedId: string; select?: (id: string) => void; requests: string[]; sent?: unknown[]; kind?: string };

function mountLandingComposer(onNavigateToSession?: (id: string) => void, agentRequests: unknown[] = [], sessionHarness?: SessionLandingHarness) {
  class Socket {
    static OPEN = 1; readyState = 0; onopen = null; onclose = null; onmessage = null; onerror = null;
    close() { this.readyState = 3; }
    send() { return undefined; }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith('/api/acp/sessions') && init?.method === 'POST') { agentRequests.push(JSON.parse(String(init.body))); return Response.json({ id: 'new-agent' }); }
    const path = String(url);
    const parsed = new URL(path, 'http://localhost');
    if (sessionHarness && parsed.pathname.endsWith('/messages')) {
      const id = parsed.pathname.split('/').at(-2)!;
      sessionHarness.requests.push(id);
      return Response.json({ messages: [{ id: 'message-' + id, sessionId: id, timestamp: '2026-01-01T00:00:00Z', provider: 'gjc', kind: sessionHarness.kind ?? 'text', role: 'assistant', content: 'Transcript ' + id }], total: 1, hasMore: false });
    }
    const body = path.endsWith('/api/acp/agents') ? { agents: [{ id: 'antigravity-cli', name: 'Antigravity CLI' }] } : path.endsWith('/api/auth/user') ? { user: { id: 'owner', username: 'owner' } }
      : path.endsWith('/permissions') ? { data: { projectId: 'project', mode: 'ask', allowAlways: [] } }
        : path.includes('/api/providers/gjc/models') ? modelCatalog
          : path.includes('/files') ? [] : {};
    return new Response(JSON.stringify(body));
  }) as typeof globalThis.fetch;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const project = { projectId: 'project', fullPath: '/fixture', displayName: 'Project', origin: 'explicit' as const };
  const running = new Map([['tail-a', { statusText: 'Working', canInterrupt: true, startedAt: Date.now(), awaitingInput: false }]]);
  function App() {
    const [selectedId, setSelectedId] = useState(sessionHarness?.selectedId ?? '');
    if (sessionHarness) sessionHarness.select = setSelectedId;
    const selectedSession = useMemo(() => selectedId ? { id: selectedId, provider: 'gjc' as const } : null, [selectedId]);
    return <ChatInterface selectedProject={project}
      selectedSession={selectedSession} processingSessions={sessionHarness ? running : undefined} onNavigateToSession={onNavigateToSession} ws={null}
      sendMessage={frame => { sessionHarness?.sent?.push(frame); return Boolean(sessionHarness?.sent); }} sessionStore={useSessionStore()} />;
  }
  return render(<QueryClientProvider client={client}><I18nextProvider i18n={i18n}><AuthProvider><WebSocketProvider><App /></WebSocketProvider></AuthProvider></I18nextProvider></QueryClientProvider>);
}

test('switching back restores Steer and targets Stop at the running session', async () => {
  const harness: SessionLandingHarness = { selectedId: 'tail-a', requests: [], sent: [] };
  const view = mountLandingComposer(undefined, [], harness);
  await view.findByText('Transcript tail-a');
  act(() => harness.select!('tail-b'));
  await view.findByText('Transcript tail-b');
  assert.equal(view.queryByRole('button', { name: /Stop · Esc/ }), null);
  act(() => harness.select!('tail-a'));
  await view.findByRole('button', { name: english.input.queue.steerNow });
  fireEvent.click(view.getByRole('button', { name: /Stop · Esc/ }));
  assert.deepEqual(harness.sent?.at(-1), { type: 'chat.abort', sessionId: 'tail-a' });
});

test('returning to a warm running session holds the transcript until it lands at the tail', async () => {
  const harness: SessionLandingHarness = { selectedId: 'tail-a', requests: [] };
  const view = mountLandingComposer(undefined, [], harness);
  const held = () => Boolean(view.container.querySelector('.chat-messages-pane [style*="visibility: hidden"]'));
  await view.findByText('Transcript tail-a');
  await waitFor(() => assert.equal(held(), false));
  act(() => harness.select!('tail-b'));
  await view.findByText('Transcript tail-b');
  await waitFor(() => assert.equal(held(), false));

  act(() => harness.select!('tail-a'));
  assert.ok(view.getByText('Transcript tail-a'), 'the warm transcript is already mounted');
  assert.equal(held(), true, 'the warm transcript must not paint its missed history during the landing');
  await waitFor(() => assert.equal(held(), false));
  assert.equal(harness.requests.filter(id => id === 'tail-a').length, 1, 'the warm window was retained');
});

const effortLabel = (view: ReturnType<typeof render>) =>
  view.getByRole('button', { name: english.input.modelReasoning.label }).textContent ?? '';

test('the composer opens on the reasoning effort this browser last chose', async () => {
  localStorage.setItem('gjc-reasoning-effort', 'high');

  const view = mountLandingComposer();

  await waitFor(() => assert.match(effortLabel(view), /High/));
  assert.doesNotMatch(effortLabel(view), /Default/);
});

test('an unrecognised stored effort leaves the composer on the default level', async () => {
  localStorage.setItem('gjc-reasoning-effort', 'turbo');

  const view = mountLandingComposer();

  await waitFor(() => assert.match(effortLabel(view), /Default/));
});


test('the normal model picker starts ACP in the current workspace and navigates to its regular route', async () => {
  const navigated: string[] = []; const requests: unknown[] = [];
  const view = mountLandingComposer(id => navigated.push(id), requests);
  const trigger = view.getByRole('button', { name: english.input.modelReasoning.label });
  await waitFor(() => assert.equal((trigger as HTMLButtonElement).disabled, false));
  fireEvent.click(trigger);
  fireEvent.click(await view.findByRole('option', { name: 'ACP' }));
  fireEvent.click(view.getByRole('option', { name: /Antigravity CLI/ }));
  await waitFor(() => assert.deepEqual(navigated, ['acp:new-agent']));
  assert.deepEqual(requests, [{ agentId: 'antigravity-cli', cwd: '/fixture' }]);
  assert.notEqual(localStorage.getItem('gjc-model'), 'acp/antigravity-cli');
});

const retries = (harness: SessionLandingHarness) => harness.sent?.filter(frame => (frame as { type: string }).type === 'chat.send') ?? [];

test('a retry refused by the socket is held and sent once on reconnect, but not after leaving the session', async () => {
  const harness: SessionLandingHarness = { selectedId: 'failed-a', requests: [], kind: 'error' };
  const view = mountLandingComposer(undefined, [], harness);
  fireEvent.click(await view.findByRole('button', { name: /^retry/i }));
  assert.equal(view.queryByText(/Not sent/), null);
  harness.sent = [];
  await waitFor(() => assert.equal(retries(harness).length, 1), { timeout: 3_000 });
  await act(() => new Promise(resolve => setTimeout(resolve, 1_200)));
  assert.equal(retries(harness).length, 1);

  harness.sent = undefined;
  act(() => harness.select!('failed-b'));
  await view.findByText('Transcript failed-b');
  // The transcript stays hidden until it lands at the tail.
  fireEvent.click(await view.findByRole('button', { name: /^retry/i }));
  act(() => harness.select!('failed-c'));
  await view.findByText('Transcript failed-c');
  harness.sent = [];
  await act(() => new Promise(resolve => setTimeout(resolve, 1_200)));
  assert.deepEqual(retries(harness), []);
});
