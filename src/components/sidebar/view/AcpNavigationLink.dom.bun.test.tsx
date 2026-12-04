import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import AcpNavigationLink from './AcpNavigationLink';
const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

test('enabled ACP has an ordinary sidebar link and active route state', async () => {
  globalThis.fetch = (async () => Response.json({ registryEnabled: true, agents: [] })) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/acp']}><nav aria-label="Sidebar"><AcpNavigationLink /></nav></MemoryRouter></QueryClientProvider>);
  await waitFor(() => assert.ok(view.getByRole('link', { name: 'ACP agents' })));
  const link = view.getByRole('link', { name: 'ACP agents' });
  assert.equal(link.getAttribute('href'), '/acp');
  assert.equal(link.getAttribute('aria-current'), 'page');
  client.clear();
});
