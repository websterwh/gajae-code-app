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
