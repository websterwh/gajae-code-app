import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('preparing Chat registers a visible workspace without sessions; first send allocates one', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'chat-draft-allocation-'));
  const old = { database: process.env.DATABASE_PATH, workspaces: process.env.WORKSPACES_ROOT };
  process.env.DATABASE_PATH = path.join(root, 'auth.db');
  process.env.WORKSPACES_ROOT = root;
  const { initializeDatabase, closeConnection, getConnection, projectsDb } = await import('@/modules/database/index.js');
  try {
    await initializeDatabase();
    const { sessionsService } = await import('../services/sessions.service.js');
    const first = await sessionsService.prepareConversationProject();
    const second = await sessionsService.prepareConversationProject();
    assert.equal(first.projectId, second.projectId);
    assert.equal(projectsDb.getProjectById(first.projectId)?.origin, 'explicit');
    const count = () => (getConnection().prepare('SELECT count(*) AS count FROM sessions').get() as { count: number }).count;
    assert.equal(count(), 0);
    const sent = await sessionsService.createConversationSession();
    assert.equal(sent.project?.projectId, first.projectId);
    assert.equal(count(), 1);
  } finally {
    closeConnection();
    if (old.database === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = old.database;
    if (old.workspaces === undefined) delete process.env.WORKSPACES_ROOT; else process.env.WORKSPACES_ROOT = old.workspaces;
    await rm(root, { recursive: true, force: true });
  }
});
