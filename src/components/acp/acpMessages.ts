import type { ChatMessage } from '../chat/types/types';

import type { AcpEvent } from './acpClient';

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(textOf).join('');
  if (content && typeof content === 'object') {
    const value = content as Record<string, unknown>;
    return typeof value.text === 'string' ? value.text : value.content ? textOf(value.content) : '';
  }
  return '';
};

/** Render ACP-owned events using the same messages and tool cards as native chats. */
export function acpMessages(events: AcpEvent[], busy: boolean): ChatMessage[] {
  const rows: ChatMessage[] = [];
  const messages = new Map<string, ChatMessage>();
  const tools = new Map<string, ChatMessage>();
  for (const event of events) {
    const update = event.payload.update;
    const kind = update?.sessionUpdate ?? event.kind;
    const timestamp = event.timestamp ?? 0;
    const id = 'acp-event-' + event.seq;
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolId = String(update?.toolCallId ?? '');
      if (!toolId) continue;
      let row = tools.get(toolId);
      if (!row) {
        row = { id, type: 'assistant', timestamp, isToolUse: true, toolId, toolName: String(update?.title ?? update?.kind ?? 'Agent tool'), toolInput: update?.rawInput ?? {} };
        tools.set(toolId, row); rows.push(row);
      }
      if (update?.title) row.toolName = String(update.title);
      if (update?.rawInput) row.toolInput = update.rawInput;
      const status = update?.status;
      if (update?.content !== undefined || status === 'completed' || status === 'failed') row.toolResult = {
        content: textOf(update?.content), isError: status === 'failed', isFinal: status === 'completed' || status === 'failed',
      };
      continue;
    }
    const text = textOf(update?.content) || event.payload.text || event.payload.message || '';
    if (!text) continue;
    const type = kind.startsWith('user_message') || kind === 'user' ? 'user'
      : kind.startsWith('agent_message') ? 'assistant'
      : kind.startsWith('agent_thought') ? 'thinking'
      : kind === 'error' ? 'error' : null;
    if (!type) continue;
    const key = update?.messageId ? type + ':' + update.messageId : null;
    const previous = key ? messages.get(key) : kind.endsWith('_chunk') && rows.at(-1)?.type === type && !rows.at(-1)?.isToolUse ? rows.at(-1) : undefined;
    if (previous) previous.content = kind.endsWith('_chunk') ? (previous.content ?? '') + text : text;
    else {
      const row: ChatMessage = { id, type, content: text, timestamp, isThinking: type === 'thinking' };
      rows.push(row); if (key) messages.set(key, row);
    }
  }
  if (!busy) for (const row of tools.values()) if (!row.toolResult || row.toolResult.isFinal === false) {
    row.toolResult = { ...row.toolResult, content: row.toolResult?.content ?? '', isFinal: false, interrupted: true };
  }
  const tail = rows.at(-1);
  if (busy && tail?.type === 'assistant' && !tail.isToolUse) tail.isStreaming = true;
  return rows;
}
