import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { createElement } from 'react';
import { I18nextProvider } from 'react-i18next';

import { resetPaletteOps, usePaletteOps } from '../../../stores/usePaletteOpsStore';
import englishSettings from '../../../i18n/locales/en/settings.json';
import { markDesktopShell } from '../../../utils/externalLink';
import type { Project, ProjectSession } from '../../../types/app';
import type { MainContentProps } from '../types/types';
import { AuthProvider } from '../../auth/context/AuthContext';
import { WebSocketProvider } from '../../../contexts/WebSocketContext';

import MainContentView from './MainContent';

function MainContent(props: MainContentProps) {
  return createElement(AuthProvider, null, createElement(WebSocketProvider, null, createElement(MainContentView, props)));
}

const originalFetch = globalThis.fetch;
const originalWindowOpen = window.open;
const originalConsoleError = console.error;

afterEach(() => {
  cleanup();
  resetPaletteOps();
  globalThis.fetch = originalFetch;
  window.open = originalWindowOpen;
  markDesktopShell(false);
  console.error = originalConsoleError;
  sessionStorage.clear();
  localStorage.clear();
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as Window & { __GAJAE_REMOTE_NATIVE__?: unknown }).__GAJAE_REMOTE_NATIVE__;
  delete (window as Window & { __GAJAE_NATIVE_BROWSER_TOKEN__?: unknown }).__GAJAE_NATIVE_BROWSER_TOKEN__;
  delete (window as Window & { __GAJAE_DESKTOP_PENDING_BROWSER_OPENS__?: unknown }).__GAJAE_DESKTOP_PENDING_BROWSER_OPENS__;
});

const project: Project = { projectId: 'project-a', displayName: 'Alpha', fullPath: '/work/alpha' };
const session: ProjectSession = { id: 'session/a', title: 'Current session', provider: 'gjc' };

function props(selectedSession: ProjectSession | null): MainContentProps {
  return {
    selectedProject: project,
    selectedSession,
    ws: null,
    sendMessage: () => undefined,
    isMobile: false,
    onMenuClick: () => undefined,
    isLoading: true,
    onInputFocusChange: () => undefined,
    onSessionProcessing: () => undefined,
    onSessionIdle: () => undefined,
    processingSessions: new Map(),
    onNavigateToSession: () => undefined,
    onNewSession: () => undefined,
    onSessionEstablished: () => undefined,
    onShowSettings: () => undefined,
    newSessionTrigger: 0,
  };
}

test('the registered browser action scopes a desktop launch to the selected session', async () => {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    calls.push({ path, method, ...(body === undefined ? {} : { body }) });
    if (path === '/api/projects?skipSynchronization=1') return new Response('[]');
    if (path.endsWith('/permissions')) {
      return new Response(JSON.stringify({ data: {
        projectId: 'project-a', projectPath: '/work/alpha', mode: 'ask', allowAlways: [], updatedAt: null,
      } }));
    }
    if (path.endsWith('/location')) return new Response(JSON.stringify({ data: { mode: 'direct', cwd: '/work/alpha' } }));
    if (path.startsWith('/api/browser/')) {
      return new Response(JSON.stringify({
        sessionId: 'session/a', activeTabId: 'tab-1',
        tabs: [{ id: 'tab-1', title: 'Example', url: 'https://example.com/', loading: false, canGoBack: false, canGoForward: false }],
        binding: { windowEpoch: 'window-1', documentEpoch: 1, origin: 'https://example.com' }, profileMode: 'persistent',
      }));
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: async () => undefined };

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { common: {}, settings: englishSettings } }, defaultNS: 'common' });
  render(createElement(
    I18nextProvider,
    { i18n },
    createElement(QueryClientProvider, { client }, createElement(MainContent, props(session))),
  ));
  usePaletteOps().openBuiltinBrowser('https://example.com/path');
  await waitFor(() => assert.ok(calls.some((call) => call.path.startsWith('/api/browser/'))));
  assert.deepEqual(calls.filter((call) => call.path.startsWith('/api/browser/')), [{
    path: '/api/browser/session%2Fa/open',
    method: 'POST',
    body: { url: 'https://example.com/path' },
  }]);
  client.clear();
});

test('the external action hands HTTP links to the OS browser even when the built-in bridge is present', async () => {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    calls.push({ path, method, ...(body === undefined ? {} : { body }) });
    if (path === '/api/projects?skipSynchronization=1') return new Response('[]');
    if (path.endsWith('/permissions')) {
      return new Response(JSON.stringify({ data: {
        projectId: 'project-a', projectPath: '/work/alpha', mode: 'ask', allowAlways: [], updatedAt: null,
      } }));
    }
    if (path.endsWith('/location')) return new Response(JSON.stringify({ data: { mode: 'direct', cwd: '/work/alpha' } }));
    if (path === '/api/system/open-browser-url') return new Response(JSON.stringify({ success: true }));
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: async () => undefined };
  markDesktopShell(true);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { common: {}, settings: englishSettings } }, defaultNS: 'common' });
  render(createElement(
    I18nextProvider,
    { i18n },
    createElement(QueryClientProvider, { client }, createElement(MainContent, props(session))),
  ));

  act(() => usePaletteOps().openExternalUrl('http://localhost:5173/path'));
  await waitFor(() => assert.ok(calls.some((call) => call.path === '/api/system/open-browser-url')));
  assert.deepEqual(calls.filter((call) => call.path === '/api/system/open-browser-url'), [
    { path: '/api/system/open-browser-url', method: 'POST', body: { url: 'http://localhost:5173/path' } },
  ]);
  client.clear();
});

test('native launch failures are visible only for the session that made the request', async () => {
  const browserCalls: string[] = [];
  let finishFirst!: (response: Response) => void;
  let browserRequest = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    if (path === '/api/projects?skipSynchronization=1') return new Response('[]');
    if (path.endsWith('/permissions')) {
      return new Response(JSON.stringify({ data: {
        projectId: 'project-a', projectPath: '/work/alpha', mode: 'ask', allowAlways: [], updatedAt: null,
      } }));
    }
    if (path.endsWith('/location')) return new Response(JSON.stringify({ data: { mode: 'direct', cwd: '/work/alpha' } }));
    if (path.startsWith('/api/browser/')) {
      browserCalls.push(path);
      browserRequest += 1;
      if (browserRequest === 1) return new Promise<Response>((resolve) => { finishFirst = resolve; });
      return new Response(JSON.stringify({ error: 'browser_busy' }), { status: 409 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: async () => undefined };
  let externalOpens = 0;
  window.open = (() => { externalOpens += 1; return null; }) as typeof window.open;

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { common: {}, settings: englishSettings } }, defaultNS: 'common' });
  const view = render(createElement(
    I18nextProvider,
    { i18n },
    createElement(QueryClientProvider, { client }, createElement(MainContent, props(session))),
  ));

  console.error = () => undefined;
  act(() => usePaletteOps().openBuiltinBrowser('https://first.example'));
  await waitFor(() => assert.deepEqual(browserCalls, ['/api/browser/session%2Fa/open']));
  const nextSession = { ...session, id: 'session-b' };
  view.rerender(createElement(
    I18nextProvider,
    { i18n },
    createElement(QueryClientProvider, { client }, createElement(MainContent, props(nextSession))),
  ));
  await act(async () => {
    finishFirst(new Response(JSON.stringify({ error: 'builtin_browser_unavailable' }), { status: 503 }));
    await new Promise((resolve) => queueMicrotask(() => resolve(undefined)));
  });
  assert.equal(view.queryByRole('alert'), null);

  act(() => usePaletteOps().openBuiltinBrowser('https://second.example'));
  await waitFor(() => assert.equal(view.getByRole('alert').textContent, englishSettings.automation.builtinBrowser.errors.busy));
  assert.deepEqual(browserCalls, ['/api/browser/session%2Fa/open', '/api/browser/session-b/open']);
  assert.equal(externalOpens, 0);

  client.clear();
});

for (const mobile of [false, true]) {
  test(`goal lifecycle and session refresh never force the ${mobile ? 'mobile' : 'desktop'} sidebar open`, async () => {
    globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const goal = { id: 'goal-one', objective: 'Existing objective', status: 'active', tokensUsed: 1, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 };
    const key = ['gjc-goal', project.projectId, session.id];
    client.setQueryData(key, { supported: true, goal, runId: null, canControl: false, resumeRequired: true });
    render(createElement(QueryClientProvider, { client }, createElement(MainContent, { ...props(session), isMobile: mobile })));
    await waitFor(() => assert.equal(JSON.parse(localStorage.getItem('agent-sidebar') ?? '{}').open, false));

    // A new goal, pause/resume change, and routine token updates should not
    // reveal the sidebar behind the user's back.
    for (const update of [
      { ...goal, tokensUsed: 20 },
      { ...goal, status: 'paused', updatedAt: 2 },
      { ...goal, status: 'active', updatedAt: 3 },
      { ...goal, id: 'goal-two', updatedAt: 4 },
    ]) {
      act(() => { client.setQueryData(key, { supported: true, goal: update, runId: null, canControl: false, resumeRequired: true }); });
      await act(async () => {});
      assert.equal(JSON.parse(localStorage.getItem('agent-sidebar') ?? '{}').open, false);
    }

    // User controls still work, and a manual close remains respected.
    act(() => usePaletteOps().toggleAgentPanel());
    await waitFor(() => assert.equal(JSON.parse(localStorage.getItem('agent-sidebar') ?? '{}').open, true));
    act(() => usePaletteOps().toggleAgentPanel());
    await waitFor(() => assert.equal(JSON.parse(localStorage.getItem('agent-sidebar') ?? '{}').open, false));
    act(() => { client.setQueryData(key, { supported: true, goal: { ...goal, status: 'complete' }, runId: null, canControl: false, resumeRequired: false }); });
    await act(async () => {});
    assert.equal(JSON.parse(localStorage.getItem('agent-sidebar') ?? '{}').open, false);
    client.clear();
  });
}

test('browser button toggles the same panel and its resize handle persists an independent width', async () => {
  const state = { sessionId: session.id, activeTabId: 'target', tabs: [{ id: 'target', title: 'QA', url: 'https://example.org/', loading: false, canGoBack: false, canGoForward: false }], binding: { windowEpoch: 'epoch', documentEpoch: 1, origin: null }, profileMode: 'persistent' };
  globalThis.fetch = (async input => {
    const url = String(input);
    if (url.endsWith('/open')) return Response.json(state);
    if (url.includes('/frame')) return Response.json({ state, image: 'fixture', width: 560, height: 500 });
    if (url.includes('projects?')) return Response.json([]);
    if (url.endsWith('/location')) return Response.json({ data: { mode: 'project', cwd: '/work/alpha' } });
    return Response.json({});
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(createElement(QueryClientProvider, { client }, createElement(MainContent, { ...props(session), isLoading: false })));
  fireEvent.click(view.getByRole('button', { name: 'Open interactive browser' }));
  await waitFor(() => assert.ok(view.getByRole('region', { name: 'Interactive browser' })));
  const handle = view.getByRole('separator', { name: 'Resize browser' });
  assert.equal(handle.getAttribute('aria-valuenow'), '560');
  fireEvent.keyDown(handle, { key: 'ArrowLeft' });
  assert.equal(handle.getAttribute('aria-valuenow'), '570');
  assert.equal(localStorage.getItem('interactive-browser-width'), '570');
  assert.equal(localStorage.getItem('agent-sidebar-width'), null);
  fireEvent.click(view.getByRole('button', { name: 'Hide interactive browser' }));
  assert.equal(view.queryByRole('region', { name: 'Interactive browser' }), null);
  fireEvent.click(view.getByRole('button', { name: 'Open interactive browser' }));
  await waitFor(() => assert.equal(view.getByRole('separator', { name: 'Resize browser' }).getAttribute('aria-valuenow'), '570'));
});

test('settings and tray browser events target the integrated tabs, including repeated URLs', async () => {
  const nativeScope = window as Window & { __GAJAE_REMOTE_NATIVE__?: boolean; __GAJAE_NATIVE_BROWSER_TOKEN__?: string };
  nativeScope.__GAJAE_REMOTE_NATIVE__ = true;
  nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__ = 'trusted-injection';
  globalThis.fetch = (async () => Response.json({})) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(createElement(QueryClientProvider, { client }, createElement(MainContent, { ...props(session), isLoading: false })));

  const launch = () => window.dispatchEvent(new CustomEvent('gajae-desktop-open-browser', { detail: { url: 'https://example.net/login' } }));
  act(launch);
  await waitFor(() => assert.ok(view.getByRole('region', { name: 'Interactive browser' })));
  assert.equal(view.getAllByRole('tab').length, 1);
  act(launch);
  await waitFor(() => assert.equal(view.getAllByRole('tab').length, 2));
  assert.ok(view.getByDisplayValue('https://example.net/login'));
  client.clear();
});

for (const emptyProject of [true, false]) {
  test(`queued desktop browser opens after React mounts with ${emptyProject ? 'no selected project' : 'a loading session'}`, async () => {
    const nativeScope = window as Window & {
      __GAJAE_REMOTE_NATIVE__?: boolean;
      __GAJAE_NATIVE_BROWSER_TOKEN__?: string;
      __GAJAE_DESKTOP_PENDING_BROWSER_OPENS__?: Array<{ url?: string }>;
    };
    nativeScope.__GAJAE_REMOTE_NATIVE__ = true;
    nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__ = 'trusted-injection';
    nativeScope.__GAJAE_DESKTOP_PENDING_BROWSER_OPENS__ = [
      { url: 'https://example.org/queued' },
      { url: 'https://example.net/second' },
    ];
    globalThis.fetch = (async () => Response.json({})) as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(createElement(QueryClientProvider, { client }, createElement(MainContent, {
      ...props(emptyProject ? null : session),
      selectedProject: emptyProject ? null : project,
      isLoading: !emptyProject,
    })));

    await waitFor(() => assert.ok(view.getByRole('region', { name: 'Interactive browser' })));
    await waitFor(() => assert.equal(view.getAllByRole('tab').length, 2));
    assert.ok(view.getByDisplayValue('https://example.net/second'));
    assert.deepEqual(nativeScope.__GAJAE_DESKTOP_PENDING_BROWSER_OPENS__, []);
    const existingBrowser = view.getByRole('region', { name: 'Interactive browser' });
    view.rerender(createElement(QueryClientProvider, { client }, createElement(MainContent, {
      ...props(emptyProject ? null : session),
      selectedProject: project,
      isLoading: false,
    })));
    await waitFor(() => assert.equal(view.getByRole('region', { name: 'Interactive browser' }), existingBrowser));
    assert.equal(view.getAllByRole('tab').length, 2);
    client.clear();
  });
}

test('returning from an OIDC document navigation restores the standalone native browser', async () => {
  const nativeScope = window as Window & {
    __GAJAE_REMOTE_NATIVE__?: boolean;
    __GAJAE_NATIVE_BROWSER_TOKEN__?: string;
  };
  nativeScope.__GAJAE_REMOTE_NATIVE__ = true;
  nativeScope.__GAJAE_NATIVE_BROWSER_TOKEN__ = 'trusted-injection';
  globalThis.fetch = (async () => Response.json({})) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const makeView = () => createElement(QueryClientProvider, { client }, createElement(MainContent, {
    ...props(null), selectedProject: null, isLoading: false,
  }));
  const first = render(makeView());
  act(() => {
    window.dispatchEvent(new CustomEvent('gajae-desktop-open-browser', {
      detail: { url: 'https://example.org/previous-document' },
    }));
  });
  await waitFor(() => assert.ok(first.getByDisplayValue('https://example.org/previous-document')));
  const tabId = first.getByRole('tab').getAttribute('data-browser-tab-id');
  window.dispatchEvent(new Event('pagehide'));
  first.unmount();

  const restored = render(makeView());
  await waitFor(() => assert.ok(restored.getByDisplayValue('https://example.org/previous-document')));
  assert.equal(restored.getByRole('tab').getAttribute('data-browser-tab-id'), tabId);
  client.clear();
});
