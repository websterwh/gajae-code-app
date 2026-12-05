import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import '../../i18n/config';

import AcpConversation from './AcpConversation';
const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; localStorage.clear(); });

for (const nativeConfig of [true, false]) test(`regular ACP chat renders normal messages and one ${nativeConfig ? 'native' : 'legacy'} model control`, async () => {
  let archived = true;
  const calls: string[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input); calls.push((init?.method || 'GET') + ' ' + url);
    if (url.endsWith('/reconnect')) { archived = false; return Response.json({ id: 'qa', remoteId: 'remote' }); }
    if (url.endsWith('/prompt')) return Response.json({ accepted: true });
    return Response.json({ id: 'qa', agentId: 'agent', cwd: '/qa', archived, busy: false, remoteId: 'remote', permissions: [], firstSeq: 1,
      configuration: { models: { currentModelId: 'legacy', availableModels: [{ modelId: 'legacy', name: 'Legacy model' }] }, ...(nativeConfig ? { configOptions: [{ id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'native', options: [{ value: 'native', name: 'Native model' }] }] } : {}) },
      events: [{ seq: 1, kind: 'user', payload: { text: 'Hello agent' } }, { seq: 2, kind: 'update', payload: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '**Normal answer**' } } } }],
    });
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter><AcpConversation session={{ id: 'acp:qa', provider: 'acp' }} project={{ projectId: 'qa', fullPath: '/qa', displayName: 'QA' }} /></MemoryRouter></QueryClientProvider>);
  assert.ok(await view.findByText('Hello agent'));
  assert.equal(view.queryByText('Claude'), null);
  assert.ok(view.getByText('Normal answer').closest('strong'), 'shared Markdown renderer renders the agent answer');
  assert.equal(view.queryByRole('combobox', { name: 'Model' }), null);
  assert.ok(view.getByRole('button', { name: 'Model and reasoning settings' }));
  assert.ok(view.getByText(nativeConfig ? 'Native model' : 'Legacy model'));
  fireEvent.change(view.getByRole('textbox', { name: 'Message' }), { target: { value: 'Next message' } });
  fireEvent.click(view.getByRole('button', { name: 'Send' }));
  await waitFor(() => assert.ok(calls.includes('POST /api/acp/sessions/qa/prompt')));
  assert.ok(calls.indexOf('POST /api/acp/sessions/qa/reconnect') < calls.indexOf('POST /api/acp/sessions/qa/prompt'));
  assert.equal(view.getByRole('textbox', { name: 'Message' }).getAttribute('value') ?? (view.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value, '');
  client.clear();
});
