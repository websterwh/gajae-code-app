import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { chatWorkspacePath, ensureChatWorkspace, isChatWorkspace } from '../services/chat-workspace.service.js';
import { isChatRuntimeCommandAllowed } from '../../../../shared/conversationMode.js';

test('conversation workspace is stable and distinct from arbitrary code projects', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'gjc-chat-mode-'));
  try {
    const target = await ensureChatWorkspace(root);
    assert.equal(target, await ensureChatWorkspace(root));
    assert.equal(isChatWorkspace(target, root), true);
    const code = path.join(root, 'code');
    await mkdir(code);
    assert.equal(isChatWorkspace(code, root), false);
    await rm(target, { recursive: true });
    await symlink(code, chatWorkspacePath(root), 'dir');
    await assert.rejects(ensureChatWorkspace(root), /symbolic link/);
    assert.equal(isChatWorkspace(code, root), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('chat mode rejects coding slash commands', () => {
  assert.equal(isChatRuntimeCommandAllowed('Explain the code'), true);
  assert.equal(isChatRuntimeCommandAllowed('/compact'), true);
  assert.equal(isChatRuntimeCommandAllowed(' /move elsewhere'), false);
  assert.equal(isChatRuntimeCommandAllowed('/skill:write'), false);
});
