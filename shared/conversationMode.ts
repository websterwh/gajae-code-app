/** Dedicated app-owned conversation project, never a coding workspace. */
export const CHAT_WORKSPACE_DIRECTORY = 'gajae-conversations-v1';
export type ConversationMode = 'chat' | 'code';
export function isChatProject(project?: { conversationMode?: ConversationMode; fullPath?: string; path?: string } | null): boolean {
  if (!project) return false;
  if (project.conversationMode) return project.conversationMode === 'chat';
  return (project.fullPath || project.path || '').replace(/[/\\]+$/u, '').split(/[/\\]/u).at(-1) === CHAT_WORKSPACE_DIRECTORY;
}
export const CHAT_TOOL_NAMES = ['ask', 'web_search', 'browser', 'calc', 'render_mermaid'] as const;
export const CHAT_SYSTEM_PROMPT = 'You are Gajae Chat, a general-purpose conversational assistant. Answer questions directly, explain, write and research as requested. Do not treat the conversation as a software project or attempt to access, execute or modify local files, shell commands, repositories, or coding workflows. Use only available conversational and web tools. Code examples in responses are welcome.';
export function isChatRuntimeCommandAllowed(content: string): boolean {
  const trimmed = content.trimStart();
  return !trimmed.startsWith('/') || /^\/compact(?:\s|$)/u.test(trimmed);
}
