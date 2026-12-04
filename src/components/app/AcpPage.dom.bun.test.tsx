import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import AcpPage from './AcpPage';
const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });
function Route() { return <output aria-label="Route">{useLocation().pathname}</output>; }

test('ACP launcher opens saved and newly created chats on the regular session route', async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input); requests.push((init?.method || 'GET') + ' ' + url);
    if (url.endsWith('/agents')) return Response.json({ agents: [{ id: 'agent', name: 'Agent' }], root: '/qa' });
    if (init?.method === 'POST') return Response.json({ id: 'new', cwd: '/qa', agentId: 'agent', permissions: [] });
    return Response.json({ sessions: [{ id: 'saved', title: 'My saved chat', cwd: '/qa', agentId: 'agent', permissions: [] }, { id: 'hidden', hidden: true, title: 'Hidden chat' }] });
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter><AcpPage workspace="/qa" /><Route /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(await view.findByRole('button', { name: 'My saved chat' }));
  assert.equal(view.getByLabelText('Route').textContent, '/session/acp:saved');
  assert.equal(view.queryByText('Hidden chat'), null);
  fireEvent.click(view.getByRole('button', { name: 'Agent' }));
  await waitFor(() => assert.equal(view.getByLabelText('Route').textContent, '/session/acp:new'));
  assert.ok(requests.includes('POST /api/acp/sessions'));
  assert.equal(view.queryByRole('log'), null, 'the launcher does not retain a separate chat interface');
  client.clear();
});
