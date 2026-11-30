/**
 * Assistant rows the runtime's own retry can discard before it continues.
 *
 * Mirrors the SDK's rule (error, aborted, or a tool call with no result yet) and
 * extends it to the whole contiguous tail: the runtime drops only the last row,
 * and one error row per provider attempt leaves several of them stacked.
 */
function isUndeliverableAssistantTail(message: unknown): boolean {
  if (message === null || typeof message !== 'object') return false;
  const candidate = message as { role?: unknown; stopReason?: unknown; content?: unknown };
  if (candidate.role !== 'assistant') return false;
  if (candidate.stopReason === 'error' || candidate.stopReason === 'aborted') return true;
  return candidate.stopReason === 'toolUse'
    && Array.isArray(candidate.content)
    && candidate.content.some((part) => part !== null && typeof part === 'object'
      && (part as { type?: unknown }).type === 'toolCall');
}

/** The transcript with every undeliverable assistant row removed from its end. */
export function trimUndeliverableAssistantTail<T>(messages: readonly T[]): T[] {
  let end = messages.length;
  while (end > 0 && isUndeliverableAssistantTail(messages[end - 1])) end -= 1;
  return messages.slice(0, end);
}

/** An assistant row the runtime treats as a finished answer, not a failure. */
export function isCompletedAssistantTail(message: unknown): boolean {
  if (message === null || typeof message !== 'object') return false;
  return (message as { role?: unknown }).role === 'assistant' && !isUndeliverableAssistantTail(message);
}
