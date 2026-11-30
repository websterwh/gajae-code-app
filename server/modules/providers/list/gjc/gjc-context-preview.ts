import { stat } from 'node:fs/promises';

import { readBoundedJsonlLines } from './gjc-sessions.provider.js';

type RecordValue = Record<string, unknown>;
type Entry = { id: string; parentId: string | null; tokens: number; usage?: number; firstKept?: string; compacted: boolean };
type ContextPreview = { tokens: number };
const MAX_ENTRIES = 100_000;
const record = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

function estimate(value: unknown): number {
  if (typeof value === 'string') return Math.ceil(value.length / 4);
  if (Array.isArray(value)) return value.reduce<number>((sum, part) => sum + estimate(part), 0);
  const object = record(value);
  if (!object) return 0;
  if (object.type === 'image') return 1_000;
  if (typeof object.text === 'string') return estimate(object.text);
  if (typeof object.thinking === 'string') return estimate(object.thinking);
  return Math.ceil(JSON.stringify(object).length / 4);
}

function usageTokens(message: RecordValue | undefined): number | undefined {
  if (message?.role !== 'assistant' || message.stopReason === 'error' || message.stopReason === 'aborted') return undefined;
  const usage = record(message.usage);
  if (!usage) return undefined;
  const total = number(usage.totalTokens) || number(usage.input) + number(usage.output)
    + number(usage.cacheRead) + number(usage.cacheWrite);
  return total > 0 ? total : undefined;
}

/** Estimate the active branch, not lifetime usage. A compaction invalidates
 * usage reports from before that boundary. No session is opened for writing. */
export async function estimateGjcContext(lines: AsyncIterable<string> | Iterable<string>): Promise<ContextPreview | null> {
  const byId = new Map<string, Entry>();
  let leaf: Entry | undefined;
  let header = false;
  for await (const line of lines) {
    if (!line.trim()) continue;
    let value: RecordValue | undefined;
    try { value = record(JSON.parse(line)); } catch { return null; }
    if (!value) return null;
    if (value.type === 'session') { header = true; continue; }
    if (typeof value.id !== 'string' || byId.has(value.id) || byId.size >= MAX_ENTRIES) return null;
    const message = value.type === 'message' ? record(value.message) : undefined;
    const compacted = value.type === 'compaction';
    const tokens = message ? estimate(message.content) + 4
      : value.type === 'custom_message' ? estimate(value.content) + 4
        : compacted || value.type === 'branch_summary' ? estimate(value.summary) + 4 : 0;
    leaf = {
      id: value.id,
      parentId: typeof value.parentId === 'string' ? value.parentId : null,
      tokens,
      usage: usageTokens(message),
      firstKept: typeof value.firstKeptEntryId === 'string' ? value.firstKeptEntryId : undefined,
      compacted,
    };
    byId.set(leaf.id, leaf);
  }
  if (!header) return null;
  const branch: Entry[] = [];
  const visited = new Set<string>();
  for (let entry = leaf; entry; entry = entry.parentId ? byId.get(entry.parentId) : undefined) {
    if (visited.has(entry.id) || (entry.parentId && !byId.has(entry.parentId))) return null;
    visited.add(entry.id);
    branch.push(entry);
  }
  branch.reverse();
  let compactIndex = -1;
  let latestUsage = -1;
  for (let index = 0; index < branch.length; index += 1) {
    if (branch[index].compacted) compactIndex = index;
    if (branch[index].usage !== undefined) latestUsage = index;
  }
  if (latestUsage > compactIndex) {
    return { tokens: branch[latestUsage].usage! + branch.slice(latestUsage + 1).reduce((sum, entry) => sum + entry.tokens, 0) };
  }
  if (compactIndex >= 0) {
    const compact = branch[compactIndex];
    const kept = branch.findIndex(entry => entry.id === compact.firstKept);
    if (kept < 0 || kept >= compactIndex) return null;
    return { tokens: compact.tokens + branch.slice(kept).filter(entry => !entry.compacted).reduce((sum, entry) => sum + entry.tokens, 0) };
  }
  return { tokens: branch.reduce((sum, entry) => sum + entry.tokens, 0) };
}

export async function readGjcContextPreview(file: string): Promise<ContextPreview | null> {
  const before = await stat(file);
  const result = await estimateGjcContext(readBoundedJsonlLines(file));
  const after = await stat(file);
  return before.size === after.size && before.mtimeMs === after.mtimeMs ? result : null;
}
