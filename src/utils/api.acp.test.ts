import assert from 'node:assert/strict';
import { test } from 'node:test';

import { api } from './api';

test('regular session controls route ACP ids to ACP, and native ids to their original API', async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = (async (input, init) => { calls.push({ url: String(input), method: init?.method ?? 'GET' }); return Response.json({ ok: true }); }) as typeof fetch;
  try {
    await api.renameSession('acp:qa', 'Name'); await api.toggleSessionStar('acp:qa');
    await api.deleteSession('acp:qa'); await api.restoreSession('acp:qa');
    await api.exportSession('acp:qa'); await api.regenerateSessionTitle('acp:qa');
    await api.deleteSession('acp:qa', true); await api.renameSession('native', 'Name');
    assert.deepEqual(calls, [
      { url: '/api/acp/sessions/qa', method: 'PUT' }, { url: '/api/acp/sessions/qa/toggle-star', method: 'POST' },
      { url: '/api/acp/sessions/qa/hide', method: 'POST' }, { url: '/api/acp/sessions/qa/restore', method: 'POST' },
      { url: '/api/acp/sessions/qa/export', method: 'GET' }, { url: '/api/acp/sessions/qa/regenerate-title', method: 'POST' },
      { url: '/api/acp/sessions/qa', method: 'DELETE' }, { url: '/api/providers/sessions/native', method: 'PUT' },
    ]);
  } finally { globalThis.fetch = original; }
});
