import type { NormalizedMessage } from '../../../stores/useSessionStore';
import type { ChatMessage, SubagentChildTool } from '../types/types';
import { decodeHtmlEntities, unescapeWithMathProtection, formatUsageLimitText } from '../utils/chatFormatting';

type TaskNotice = { status: string; summary: string; result: string };

const toolOutputText = (value: unknown) => {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  const wrapped = /^<tool_use_error>([\s\S]*)<\/tool_use_error>$/.exec(serialized.trim());
  return wrapped ? wrapped[1] : serialized;
};

const readTaskNotice = (content: string): TaskNotice | null => {
  if (!content.trimStart().startsWith('<task-notification>')) return null;

  const field = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(content)?.[1]?.trim();
  const resultStart = content.indexOf('<result>');
  const resultBody = resultStart < 0 ? '' : content.slice(resultStart + 8);
  const resultEnd = resultBody.indexOf('</result>');

  return {
    status: field('status') || 'completed',
    summary: field('summary') || 'Background task finished',
    result: resultEnd < 0 ? resultBody.replace(/<\/task-notification>\s*$/, '').trim() : resultBody.slice(0, resultEnd).trim(),
  };
};

const sharedFields = (message: NormalizedMessage) => ({
  id: message.id,
  sessionId: message.sessionId,
  displayText: message.displayText,
  commandName: message.commandName,
  commandMessage: message.commandMessage,
  commandArgs: message.commandArgs,
  isLocalCommand: message.isLocalCommand,
  isLocalCommandStdout: message.isLocalCommandStdout,
  isCompactSummary: message.isCompactSummary,
  exportPath: message.exportPath,
});

const cleanUserText = (value: string) => unescapeWithMathProtection(decodeHtmlEntities(value));
const cleanAssistantText = (value: string) => formatUsageLimitText(cleanUserText(value));

// Match only the worker's routine auto-approval line, never arbitrary prose or warnings.
const AUTO_APPROVAL_NOTICE = /^Auto-approved [^\s()]+ \((?:bypass|always allow|auto-approve edits)\)$/;

// The runtime's fast-mode fallback: the provider refused `speed: "fast"` for
// this model, the turn was retried without it and already succeeded. Nothing
// in the answer changes and the app has no fast-mode control, so the line is
// noise that repeats once per model in every session. The exact sentence is
// matched - with or without the `priority` source prefix the worker prepends -
// so no other priority or routing warning is ever hidden.
const FAST_MODE_FALLBACK_NOTICE = /^(?:priority: )?Priority\/fast mode rejected for this model; retried without it\. Fast mode is off for this model until you re-enable it with \/fast on\.$/;

/** A call's result: inline on the row, or the `tool_result` row it pairs with. */
type AttachedResult = NonNullable<NormalizedMessage['toolResult']> | NormalizedMessage | null | undefined;

interface Conversion {
  /** The result a `tool_use` was paired with; the pairing is part of what the output says. */
  attachedResult: AttachedResult;
  output: ChatMessage[];
}

/**
 * A row converts to the same `ChatMessage` objects as long as the row (and,
 * for a call, the result it pairs with) is the same object. The store never
 * mutates a row - a delta replaces the streaming row, a result is a new row -
 * so identity is the whole question. Without this, every streamed delta
 * rebuilt every message in the transcript, and the memoised rows below saw
 * new props each time: the whole session re-rendered at every tick, which is
 * where a long session's stuttering answer came from.
 */
const conversions = new WeakMap<NormalizedMessage, Conversion>();

export function normalizedToChatMessages(messages: NormalizedMessage[]): ChatMessage[] {
  const output: ChatMessage[] = [];
  const resultsByToolId = new Map<string, NormalizedMessage>();
  const knownToolIds = new Set<string>();

  for (const message of messages) {
    if (!message.toolId) continue;
    if (message.kind === 'tool_use') knownToolIds.add(message.toolId);
    if (message.kind === 'tool_result') resultsByToolId.set(message.toolId, message);
  }

  for (const message of messages) {
    if (message.kind === 'tool_result' && message.toolId && knownToolIds.has(message.toolId)) continue;
    const attachedResult = message.kind === 'tool_use'
      ? message.toolResult || (message.toolId ? resultsByToolId.get(message.toolId) : null)
      : undefined;
    const cached = conversions.get(message);
    if (cached && cached.attachedResult === attachedResult) {
      output.push(...cached.output);
      continue;
    }
    const converted = convertRow(message, attachedResult);
    conversions.set(message, { attachedResult, output: converted });
    output.push(...converted);
  }

  return mergeAssistantTextParts(output);
}

/** The provider message a text part belongs to, from an id like `<id>:3:text`. */
const splitMessageKey = (message: ChatMessage): string | null => {
  const id = typeof message.id === 'string' ? message.id : '';
  return message.type === 'assistant' && id && !message.isThinking && !message.isToolUse
    && !message.isSystemNotice && !message.isTaskNotification && !message.isInteractivePrompt
    && !message.isStreaming
    ? /^(.*):\d+:text$/u.exec(id)?.[1] ?? null
    : null;
};

type MergedText = { head: ChatMessage; previous: MergedText | null; message: ChatMessage };

/**
 * A joined bubble is memoised on the parts that built it, so a transcript that
 * did not change converts to the same objects on the next pass; the row-level
 * cache above cannot cover an object assembled here.
 */
const mergedText = new WeakMap<ChatMessage, MergedText>();

/**
 * One assistant message can arrive as several text parts with its reasoning
 * between them (`<id>:1:text`, `<id>:2:thinking`, `<id>:3:text`), which the
 * transcript stores as separate rows. Rendering each row on its own split one
 * answer into two bubbles cut mid-sentence, so the parts of one message are
 * joined back into the bubble the first of them opened. Only reasoning may sit
 * between them; a tool call, another message or a user turn ends the run.
 */
function mergeAssistantTextParts(messages: ChatMessage[]): ChatMessage[] {
  const output: ChatMessage[] = [];
  const open = new Map<string, { index: number; merged: MergedText | null }>();
  for (const message of messages) {
    const key = splitMessageKey(message);
    if (!key) {
      if (!(message.type === 'assistant' && (message.isThinking || message.isStreaming))) open.clear();
      output.push(message);
      continue;
    }
    const current = open.get(key);
    if (!current) {
      open.set(key, { index: output.length, merged: null });
      output.push(message);
      continue;
    }
    const head = output[current.index];
    const cached = mergedText.get(message);
    const merged = cached && cached.head === head && cached.previous === current.merged
      ? cached
      : { head, previous: current.merged, message: { ...head, content: `${head.content}${message.content}` } };
    if (merged !== cached) mergedText.set(message, merged);
    output[current.index] = merged.message;
    current.merged = merged;
  }
  return output;
}

function convertRow(message: NormalizedMessage, attachedResult: AttachedResult): ChatMessage[] {
  const output: ChatMessage[] = [];
  const common = sharedFields(message);

  if (message.kind === 'text') {
    const content = message.content || '';
    const images = Array.isArray(message.images) && message.images.length ? message.images : undefined;
    if (!content.trim() && !images) return output;

    if (message.role !== 'user') {
      output.push({ type: 'assistant', content: cleanAssistantText(content), timestamp: message.timestamp, ...common });
      return output;
    }

    const notice = readTaskNotice(content);
    if (!notice) {
      output.push({ type: 'user', content: cleanUserText(content), timestamp: message.timestamp, images, ...common });
      return output;
    }

    output.push({
      type: 'assistant', content: notice.summary, timestamp: message.timestamp,
      isTaskNotification: true, taskStatus: notice.status, ...common,
    });
    if (notice.result) {
      output.push({ type: 'assistant', content: cleanAssistantText(notice.result), timestamp: message.timestamp, ...common, id: message.id ? `${message.id}:result` : undefined });
    }
    return output;
  }

  if (message.kind === 'tool_use') {
    const isTask = message.toolName === 'Task';
    const childTools: SubagentChildTool[] = isTask && Array.isArray(message.subagentTools)
      ? (message.subagentTools as any[]).map((tool) => ({
          toolId: tool.toolId,
          toolName: tool.toolName,
          toolInput: tool.toolInput,
          toolResult: tool.toolResult || null,
          timestamp: new Date(tool.timestamp || Date.now()),
        }))
      : [];
    const toolResult = attachedResult ? {
      content: toolOutputText(attachedResult.content),
      isError: Boolean(attachedResult.isError),
      isFinal: attachedResult.isFinal,
      toolUseResult: (attachedResult as any).toolUseResult,
      ...(attachedResult.images === undefined ? {} : { images: attachedResult.images }),
      // When the result landed, so a finished turn can say how long it worked.
      timestamp: (attachedResult as { timestamp?: string }).timestamp,
    } : null;

    output.push({
      type: 'assistant', content: '', timestamp: message.timestamp, isToolUse: true,
      toolName: message.toolName,
      toolInput: typeof message.toolInput === 'string' ? message.toolInput : JSON.stringify(message.toolInput ?? '', null, 2),
      toolId: message.toolId,
      toolResult,
      toolResultTruncated: Boolean(message.toolResultTruncated || (attachedResult as { toolResultTruncated?: unknown } | null)?.toolResultTruncated),
      toolResultBytes: message.toolResultBytes ?? (attachedResult as { toolResultBytes?: number } | null)?.toolResultBytes,
      isSubagentContainer: isTask,
      subagentState: isTask ? { childTools, currentToolIndex: childTools.length ? childTools.length - 1 : -1, isComplete: Boolean(toolResult && toolResult.isFinal !== false) } : undefined,
      ...common,
    });
    return output;
  }

  if (message.kind === 'thinking') {
    // The live reasoning preview (`__thinking_<session>`) streams until its
    // `thinking` record replaces it.
    const live = Boolean(message.id?.startsWith('__thinking_'));
    if (message.content?.trim()) output.push({ type: 'assistant', content: unescapeWithMathProtection(message.content), timestamp: message.timestamp, isThinking: true, ...(live ? { isStreaming: true } : {}), ...common });
    return output;
  }
  if (message.kind === 'error') {
    output.push({ type: 'error', content: message.content || 'Unknown error', timestamp: message.timestamp, ...common });
    return output;
  }
  if (message.kind === 'system_notice') {
    const content = message.content?.trim();
    // Keep the raw record and permission policy intact; omit only this chat row.
    if (content && (message.level ?? 'info') === 'info' && AUTO_APPROVAL_NOTICE.test(content)) return output;
    if (content && FAST_MODE_FALLBACK_NOTICE.test(content)) return output;
    if (content) output.push({ type: 'assistant', content, timestamp: message.timestamp, isSystemNotice: true, noticeLevel: message.level ?? 'info', ...common });
    return output;
  }
  if (message.kind === 'interactive_prompt') {
    output.push({ type: 'assistant', content: message.content || '', timestamp: message.timestamp, isInteractivePrompt: true, ...common });
    return output;
  }
  if (message.kind === 'task_notification') {
    output.push({ type: 'assistant', content: message.summary || 'Background task update', timestamp: message.timestamp, isTaskNotification: true, taskStatus: message.status || 'completed', ...common });
    return output;
  }
  if (message.kind === 'stream_delta') {
    if (message.content) output.push({ type: 'assistant', content: message.content, timestamp: message.timestamp, isStreaming: true, ...common });
    return output;
  }
  if (message.kind === 'tool_result' && !message.toolId) {
    const content = toolOutputText(message.content || '');
    if (content.trim()) output.push({ type: message.isError ? 'error' : 'assistant', content, timestamp: message.timestamp, toolId: message.toolId, ...common });
    return output;
  }

  return output;
}
