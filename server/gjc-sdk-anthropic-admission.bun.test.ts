import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

import { z } from 'zod';

const load = (path: string) => import(new URL(`../node_modules/@gajae-code/${path}`, import.meta.url).href);
const { agentLoop } = await load('agent-core/src/agent-loop.ts');
const { streamAnthropic } = await load('ai/src/providers/anthropic.ts');

const model = {
  id: 'claude-sonnet-4-5', name: 'Offline Claude', provider: 'anthropic', api: 'anthropic-messages',
  baseUrl: 'https://api.anthropic.com', reasoning: false, input: ['text'], contextWindow: 100000, maxTokens: 1000,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

function reply(name?: string) {
  const events = [
    { type: 'message_start', message: { id: 'msg_test', usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: name
      ? { type: 'tool_use', id: 'toolu_test', name, input: {} } : { type: 'text', text: 'done' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: name ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}

async function dispatch(responseName: string, { oauth = true, forceRead = false } = {}) {
  const executed: string[] = [];
  const tools = ['read', 'proxy_read', 'edit', 'find', 'computer'].map(name => ({
    name, label: name, description: name, parameters: z.object({}),
    async execute() {
      executed.push(name);
      return { content: [{ type: 'text', text: 'ok' }], details: {} };
    },
  }));
  const sent: { tools: { name: string }[]; tool_choice?: { name?: string } }[] = [];
  const events = agentLoop([{ role: 'user', content: 'offline', timestamp: Date.now() }],
    { systemPrompt: [], messages: [], tools }, {
      model, convertToLlm: (messages: unknown[]) => messages, getApiKey: async () => 'offline',
      onPayload: (payload: { tools: { name: string }[] }) => ({ ...payload,
        tools: payload.tools.filter(tool => tool.name !== (oauth ? 'proxy_edit' : 'edit')),
        tool_choice: forceRead ? { type: 'tool', name: oauth ? 'proxy_read' : 'read' } : { type: 'auto' },
      }),
    }, undefined, (m: unknown, context: unknown, options: object) => streamAnthropic(m, context, {
      ...options, isOAuth: oauth, fetch: async (input: string | Request | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        sent.push(request.headers.get('content-encoding') === 'gzip'
          ? JSON.parse(gunzipSync(new Uint8Array(await request.arrayBuffer())).toString()) : await request.json());
        return reply(sent.length === 1 ? responseName : undefined);
      },
    }));
  for await (const _event of events) { /* drain the real provider and dispatch loop */ }
  assert.deepEqual(sent[0]?.tools.map(tool => tool.name), oauth
    ? ['proxy_read', 'proxy_proxy_read', 'proxy_find', 'computer'] : ['read', 'proxy_read', 'find', 'computer']);
  assert.equal(sent[0]?.tool_choice?.name, forceRead ? (oauth ? 'proxy_read' : 'read') : undefined);
  return executed;
}

test('Claude OAuth admits the decoded tool, not a same-named wire collision', async () => {
  assert.deepEqual(await dispatch('proxy_read', { forceRead: true }), ['read']);
  assert.deepEqual(await dispatch('proxy_proxy_read'), ['proxy_read']);
  assert.deepEqual(await dispatch('computer'), ['computer']);
});

test('Claude OAuth keeps the post-hook submitted list and named choice restrictive', async () => {
  assert.deepEqual(await dispatch('proxy_find', { forceRead: true }), []);
  assert.deepEqual(await dispatch('proxy_edit'), []);
  assert.deepEqual(await dispatch('proxy_proxy_read', { forceRead: true }), []);
});

test('API key requests do not treat proxy_ as an alias', async () => {
  assert.deepEqual(await dispatch('proxy_read', { oauth: false }), ['proxy_read']);
  assert.deepEqual(await dispatch('proxy_read', { oauth: false, forceRead: true }), []);
});
