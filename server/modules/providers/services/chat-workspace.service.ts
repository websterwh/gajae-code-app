import { realpathSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import { WORKSPACES_ROOT } from '@/shared/utils.js';

import { CHAT_WORKSPACE_DIRECTORY } from '../../../../shared/conversationMode.js';

export function chatWorkspacePath(root = WORKSPACES_ROOT): string {
  return path.join(root, CHAT_WORKSPACE_DIRECTORY);
}
export function isChatWorkspace(candidate?: string | null, root = WORKSPACES_ROOT): boolean {
  if (!candidate) return false;
  const target = chatWorkspacePath(root);
  try { return realpathSync(candidate) === path.join(realpathSync(root), CHAT_WORKSPACE_DIRECTORY); }
  catch { return path.resolve(candidate) === path.resolve(target); }
}
export async function ensureChatWorkspace(root = WORKSPACES_ROOT): Promise<string> {
  const target = chatWorkspacePath(root);
  await mkdir(target, { recursive: true, mode: 0o700 });
  const canonicalRoot = await realpath(root);
  const canonical = await realpath(target);
  if (canonical !== path.join(canonicalRoot, CHAT_WORKSPACE_DIRECTORY)) throw new Error('Chat workspace must not be a symbolic link.');
  return canonical;
}
