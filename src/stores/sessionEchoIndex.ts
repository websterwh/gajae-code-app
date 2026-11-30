import type { NormalizedMessage } from './useSessionStore';

const LOCAL_ACTIVITY_WINDOW = 5 * 60 * 1000;
const CLOCK_TOLERANCE = 10_000;

export const messageTime = (message: NormalizedMessage) => {
  const parsed = Date.parse(message.timestamp);
  return Number.isFinite(parsed) ? parsed : null;
};
export const chronological = (left: NormalizedMessage, right: NormalizedMessage) => (messageTime(left) ?? 0) - (messageTime(right) ?? 0);
export const userContent = (message: NormalizedMessage) => message.kind === 'text' && message.role === 'user' && message.content?.trim() ? message.content.trim() : null;

export function localUserIsPersisted(local: NormalizedMessage, server: NormalizedMessage[]) {
  const text = userContent(local);
  const sentAt = messageTime(local);
  if (!text || sentAt === null) return false;
  return server.some((candidate) => {
    const recordedAt = messageTime(candidate);
    return userContent(candidate) === text && recordedAt !== null && recordedAt >= sentAt - CLOCK_TOLERANCE && recordedAt - sentAt <= LOCAL_ACTIVITY_WINDOW;
  });
}

type Anchor = { at: number; index: number };
type TurnContent = { thinking: Set<string>; answers: Set<string> };

/** Reuse the same turn anchors and persisted content for every echo in a single reconciliation. */
export function createAssistantEchoMatcher(server: NormalizedMessage[], realtime: NormalizedMessage[], diskIds: ReadonlySet<string>) {
  let anchors: Anchor[] | undefined;
  const contents = new Map<number, TurnContent>();

  const buildAnchors = () => {
    const indices = new Map<NormalizedMessage, number>();
    server.forEach((row, index) => { if (!indices.has(row)) indices.set(row, index); });
    const pendingUsers = realtime.filter(row => userContent(row)
      && !diskIds.has(row.id)
      && !(row.id?.startsWith('local_') && localUserIsPersisted(row, server)));
    // Stable ordering is significant: an equally timed pending user follows
    // the persisted one, just as it did in the per-message reconciliation.
    return [...server.filter(row => userContent(row)), ...pendingUsers].flatMap(row => {
      const at = messageTime(row);
      return at === null ? [] : [{ at, index: indices.get(row) ?? -1 }];
    }).sort((left, right) => left.at - right.at);
  };

  return (message: NormalizedMessage): boolean => {
    const content = message.content?.trim();
    const targetAt = messageTime(message);
    if (!content || targetAt === null) return false;
    anchors ??= buildAnchors();

    // Find the last user at or before this echo, including equal timestamps.
    let low = 0;
    let high = anchors.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (anchors[mid].at <= targetAt) low = mid + 1;
      else high = mid;
    }
    const anchor = anchors[low - 1];
    if (anchor && anchor.index < 0) return false;
    const began = (anchor?.index ?? -1) + 1;
    let turn = contents.get(began);
    if (!turn) {
      turn = { thinking: new Set(), answers: new Set() };
      for (let index = began; index < server.length; index += 1) {
        const row = server[index];
        if (row.kind === 'text' && row.role === 'user') break;
        const text = row.content?.trim();
        if (!text) continue;
        if (row.kind === 'thinking') turn.thinking.add(text);
        else if (row.kind === 'text' && row.role === 'assistant') turn.answers.add(text);
      }
      contents.set(began, turn);
    }
    return (message.kind === 'thinking' ? turn.thinking : turn.answers).has(content);
  };
}
