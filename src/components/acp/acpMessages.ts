import { acpToolInput, acpToolName } from '../../../shared/acpTools';
import type { ChatMessage } from '../chat/types/types';

import type { AcpEvent } from './acpClient';

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(textOf).join('');
  if (content && typeof content === 'object') {
    const value = content as Record<string, unknown>;
    return typeof value.text === 'string' ? value.text : value.content ? textOf(value.content)
      : typeof value.output === 'string' ? value.output : [value.stdout, value.stderr].filter(item => typeof item === 'string').join('\n');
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
        row = { id, type: 'assistant', timestamp, isToolUse: true, toolId, toolName: acpToolName(update), toolInput: acpToolInput(acpToolName(update), update?.rawInput, update?.title) };
        tools.set(toolId, row); rows.push(row);
      }
      if (update?.kind) row.toolName = acpToolName(update);
      if (update?.rawInput || update?.title) row.toolInput = acpToolInput(row.toolName ?? 'agent_tool', update?.rawInput ?? row.toolInput, update?.title);
      const status = update?.status;
      const output = update?.content !== undefined ? textOf(update.content) : update?.rawOutput !== undefined ? textOf(update.rawOutput) : row.toolResult?.content ?? '';
      if (update?.content !== undefined || update?.rawOutput !== undefined || status === 'completed' || status === 'failed') row.toolResult = {
        content: output, isError: status === 'failed' || (row.toolName === 'bash' && String(output).includes('Command failed to run: connecting to sandbox server:')), isFinal: status === 'completed' || status === 'failed',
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
