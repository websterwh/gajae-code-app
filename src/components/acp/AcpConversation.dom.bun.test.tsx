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
    if (url.includes('/permissions')) return Response.json({ data: { projectId: 'qa', projectPath: '/qa', mode: 'ask', allowAlways: [] } });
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
  fireEvent.change(view.getByPlaceholderText('Message your agent…'), { target: { value: 'Next message' } });
  fireEvent.click(view.getByRole('button', { name: 'Send' }));
  await waitFor(() => assert.ok(calls.includes('POST /api/acp/sessions/qa/prompt')));
  assert.ok(calls.indexOf('POST /api/acp/sessions/qa/reconnect') < calls.indexOf('POST /api/acp/sessions/qa/prompt'));
  assert.equal(view.getByPlaceholderText('Message your agent…').getAttribute('value') ?? (view.getByPlaceholderText('Message your agent…') as HTMLTextAreaElement).value, '');
  client.clear();
});

for (const skip of [false, true]) test(`ACP shared controls, voice and retry with ${skip ? 'skip all' : 'always allow'}`, async () => {
  localStorage.setItem('uiPreferences', JSON.stringify({ voiceEnabled: true }));
  const submitted: unknown[] = []; const approvals: unknown[] = [];
  let pending = true;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.includes('/api/voice/health')) return Response.json({ configured: true });
    if (url.includes('/api/projects/')) return Response.json({ data: { projectId: 'qa', projectPath: '/qa', mode: 'ask', allowAlways: [] } });
    if (url.endsWith('/permission')) { approvals.push(JSON.parse(String(init?.body))); pending = false; return Response.json({ ok: true }); }
    if (url.endsWith('/prompt')) { submitted.push(JSON.parse(String(init?.body))); return Response.json({ accepted: true }); }
    return Response.json({ id: 'qa', agentId: 'agent', remoteId: 'remote', archived: false, busy: false, firstSeq: 1,
      permissions: pending ? (skip ? ['permission', 'second'] : ['permission']).map(id => ({ id, request: { toolCall: { kind: 'execute', title: 'printf QA', rawInput: { command: 'printf QA' } }, options: [{ optionId: 'agent-yes', kind: 'allow_once', name: 'Allow' }, { optionId: 'agent-no', kind: 'reject_once', name: 'Deny' }] } })) : [],
      configuration: { models: { currentModelId: 'model', availableModels: [{ modelId: 'model', name: 'Agent model' }] } },
      events: [{ seq: 1, kind: 'user', payload: { text: 'Original ACP prompt' } }, { seq: 2, kind: 'update', payload: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Previous response' } } } }, { seq: 3, kind: 'error', payload: { message: 'Transient failure' } }],
    });
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter><AcpConversation session={{ id: 'acp:qa', provider: 'acp' }} project={{ projectId: 'qa', fullPath: '/qa', displayName: 'QA' }} /></MemoryRouter></QueryClientProvider>);
  assert.ok((await view.findAllByText('printf QA')).length > 0);
  assert.ok(await view.findByRole('button', { name: 'Permission mode' }));
  assert.ok(await view.findByRole('button', { name: 'Dictate message' }));
  assert.ok(await view.findByRole('button', { name: 'Speak response' }));
  assert.equal(view.queryByRole('button', { name: 'Agent setup' }), null);
  assert.equal(view.queryByRole('button', { name: 'Choose a skill' }), null);
  assert.equal(view.queryByRole('button', { name: 'Add images' }), null);
  assert.equal(view.getAllByRole('textbox').length, 1, 'no unsupported attachment input leaves a blank control');
  const always = view.container.querySelector<HTMLButtonElement>('[data-action="always-allow"]')!;
  fireEvent.click(skip ? view.getByRole('button', { name: 'Skip all' }) : always);
  await waitFor(() => assert.deepEqual(approvals, skip ? [{ id: 'permission', optionId: null }, { id: 'second', optionId: null }] : [{ id: 'permission', optionId: 'agent-yes', always: true }]));
  fireEvent.change(view.getByPlaceholderText('Message your agent…'), { target: { value: '/retry' } });
  fireEvent.click(view.getByRole('button', { name: 'Send' }));
  await waitFor(() => assert.deepEqual(submitted, [{ text: 'Original ACP prompt' }]));
  client.clear();
});

test('ACP thinking shares the native model button and other settings use buttons with exact agent values', async () => {
  let effort = 'level:2'; let mode = 'auto';
  const changes: unknown[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.includes('/api/projects/')) return Response.json({ data: { projectId: 'qa', projectPath: '/qa', mode: 'ask', allowAlways: [] } });
    if (url.endsWith('/workflows')) return Response.json({ workflows: [] });
    if (url.endsWith('/config')) { const body = JSON.parse(String(init?.body)); changes.push(body); if (body.configId === 'thinking') effort = body.value; else mode = body.value; return Response.json({ ok: true }); }
    return Response.json({ id: 'qa', agentId: 'agent', remoteId: 'remote', archived: false, busy: false, permissions: [], events: [], firstSeq: 1,
      configuration: { configOptions: [
        { id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'hydrogen', options: [{ value: 'hydrogen', name: 'Gemini 4 Hydrogen' }] },
        { id: 'thinking', name: 'Thinking Level', type: 'select', currentValue: effort, options: [{ value: 'level:1', name: 'Low' }, { value: 'level:2', name: 'High' }] },
        { id: 'agent-mode', name: 'Mode', type: 'select', currentValue: mode, options: [{ value: 'auto', name: 'Auto' }, { value: 'plan-only', name: 'Plan' }] },
      ] },
    });
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter><AcpConversation session={{ id: 'acp:qa', provider: 'acp' }} project={{ projectId: 'qa', fullPath: '/qa', displayName: 'QA' }} /></MemoryRouter></QueryClientProvider>);
  const model = await view.findByRole('button', { name: 'Model and reasoning settings' });
  assert.match(model.textContent ?? '', /Gemini 4 Hydrogen.*High/);
  assert.equal(view.queryAllByRole('combobox').length, 0, 'browser-native selects do not remain in the toolbar');
  fireEvent.click(model);
  assert.ok(view.getByRole('listbox', { name: 'Thinking Level' }));
  fireEvent.click(view.getByRole('option', { name: 'Low' }));
  await waitFor(() => assert.match(model.textContent ?? '', /Low/));
  fireEvent.click(view.getByRole('button', { name: 'Mode' }));
  fireEvent.click(view.getByRole('option', { name: 'Plan' }));
  await waitFor(() => assert.equal(view.getByRole('button', { name: 'Mode' }).textContent, 'Plan'));
  assert.deepEqual(changes, [{ configId: 'thinking', value: 'level:1' }, { configId: 'agent-mode', value: 'plan-only' }]);
  client.clear();
});
