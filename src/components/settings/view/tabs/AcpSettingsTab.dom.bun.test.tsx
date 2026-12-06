import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import AcpSettingsTab from './AcpSettingsTab';
const originalFetch = globalThis.fetch;
const originalConfirm = window.confirm;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; window.confirm = originalConfirm; });

test('the explicit Enable ACP switch saves the choice without a second browser confirmation', async () => {
  let enabled = false;
  let confirms = 0;
  const writes: unknown[] = [];
  window.confirm = () => { confirms++; return false; };
  globalThis.fetch = (async (url, options) => {
    if (String(url).endsWith('/settings')) {
      if (options?.method === 'PUT') {
        const body = JSON.parse(String(options.body));
        writes.push(body);
        enabled = body.enabled;
      }
      return Response.json({ enabled, supported: true });
    }
    return Response.json({ agents: [] });
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><AcpSettingsTab /></QueryClientProvider>);
  const toggle = await view.findByRole('checkbox', { name: 'Enable ACP' });
  fireEvent.click(toggle);
  await waitFor(() => assert.equal((toggle as HTMLInputElement).checked, true));
  assert.equal(confirms, 0);
  assert.deepEqual(writes, [{ enabled: true, confirmed: true }]);
  client.clear();
});

test('native SDK replaces the standalone settings with Antigravity configuration and discovery', async () => {
  const calls: string[] = [];
  const saved = { supported: true, cliPath: 'agy', mode: 'bridge', permissionMode: 'deny', requiresRestart: false };
  window.confirm = () => true;
  globalThis.fetch = (async (url, options) => {
    calls.push(String(url));
    if (String(url).endsWith('/native-antigravity/test')) return Response.json({ models: ['agy/gemini-4-neon'] });
    if (String(url).endsWith('/native-antigravity')) {
      if (options?.method === 'PUT') {
        const body = JSON.parse(String(options.body));
        assert.deepEqual(body, { cliPath: '/data/bin/agy', mode: 'bridge', permissionMode: 'deny', confirmed: true });
        return Response.json({ ...saved, cliPath: body.cliPath, requiresRestart: true });
      }
      return Response.json(saved);
    }
    throw new Error('Unexpected legacy ACP request');
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><AcpSettingsTab /></QueryClientProvider>);
  await view.findByRole('heading', { name: 'Antigravity ACP' });
  assert.equal(view.queryByText('Agent registry'), null);
  fireEvent.click(view.getByRole('button', { name: 'Test connection' }));
  await view.findByText('agy/gemini-4-neon');
  fireEvent.change(view.getByRole('textbox', { name: 'Antigravity CLI executable' }), { target: { value: '/data/bin/agy' } });
  fireEvent.click(view.getByRole('button', { name: 'Save settings' }));
  await view.findByText(/Restart the app after active sessions finish/);
  assert.equal((view.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled, true);
  assert.ok(calls.every(url => url.includes('/native-antigravity')));
  client.clear();
});
