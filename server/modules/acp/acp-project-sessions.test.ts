import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { archivedAcpSessions, runningAcpSessions, setAcpSessionReader, withAcpSessions } from './acp-project-sessions.js';

afterEach(() => setAcpSessionReader(undefined));
test('ACP merges only the requested owner, preserves native rows and joins workspace execution folders', async () => {
  const readers: string[] = [];
  setAcpSessionReader(async owner => {
    readers.push(owner);
    return owner === 'owner' ? [
      { id: 'one', cwd: '/workspace/app/.gjc-worktrees/job-1', agentId: 'agent', title: 'ACP one', touched: 10, busy: true, permissions: [{}] },
      { id: 'hidden', cwd: '/workspace/app', agentId: 'agent', touched: 20, hidden: true },
    ] : [];
  });
  const original = [{ projectId: 'app', path: '/workspace/app', fullPath: '/workspace/app', displayName: 'App', origin: 'explicit' as const, isStarred: false, createdAt: null, sessions: [{ id: 'native', provider: 'gjc', summary: 'Native', isStarred: false, messageCount: 0, lastActivity: new Date(0).toISOString() }], sessionMeta: { total: 1, hasMore: false } }];
  const result = await withAcpSessions(original, 'owner');
  assert.equal(result.length, 1); assert.deepEqual(result[0].sessions.map(row => row.id), ['acp:one', 'native']);
  assert.equal(result[0].sessionMeta.total, 2); assert.equal(original[0].sessions.length, 1);
  assert.deepEqual((await withAcpSessions(original, 'foreign'))[0].sessions, original[0].sessions);
  assert.equal((await runningAcpSessions('owner'))[0].awaitingInput, true);
  assert.equal((await archivedAcpSessions('owner'))[0].sessionId, 'acp:hidden');
  assert.ok(readers.every(owner => owner === 'owner' || owner === 'foreign'));
});

test('archived or removed registered workspaces do not reappear through ACP history', async () => {
  setAcpSessionReader(async () => [
    { id: 'archived', projectId: 'old', cwd: '/workspace/archived', agentId: 'agent', touched: 1 },
    { id: 'deleted', projectId: 'gone', cwd: '/workspace/deleted', agentId: 'agent', touched: 1 },
  ], cwd => cwd === '/workspace/archived' ? { project_id: 'old', isArchived: true } : null);
  assert.deepEqual(await withAcpSessions([], 'owner'), []);
  assert.equal((await archivedAcpSessions('owner')).length, 2);
});
