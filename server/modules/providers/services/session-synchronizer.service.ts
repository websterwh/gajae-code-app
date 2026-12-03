import { existsSync } from 'node:fs';

import { appConfigDb, scanStateDb, sessionsDb, sessionWorktreesDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import type { LLMProvider } from '@/shared/types.js';

import { isSessionRelocating } from './session-relocations.js';

const MOVE_RECOVERY_KEY = 'session_move_row_recovery_v1';

type SessionSynchronizeResult = { processedByProvider: Record<LLMProvider, number>; failures: string[]; pruned: number };
type ProviderScan = { provider: LLMProvider; processed: number };
type TranscriptRow = { session_id: string; jsonl_path: string | null };

/**
 * The forward scan below only ever discovers sessions, never un-discovers
 * them: a transcript deleted by hand outside the app leaves its DB row
 * behind forever, reappearing on every refresh with nothing to open. A
 * worktree-bound session keeps its row regardless of jsonl_path, because its
 * checkout (not the transcript file) is the thing that makes it real, and
 * deleting that goes through the worktree release path with its own
 * dirty/running checks - never silently here.
 */
function deleteRowsWithMissingTranscripts(rows: readonly TranscriptRow[]): string[] {
  const removed: string[] = [];
  for (const row of rows) {
    if (isSessionRelocating(row.session_id) || !row.jsonl_path || existsSync(row.jsonl_path)) continue;
    if (sessionWorktreesDb.get(row.session_id)) continue;
    if (sessionsDb.deleteSessionById(row.session_id)) removed.push(row.session_id);
  }
  return removed;
}

export function pruneSessionsWithMissingTranscripts(): number {
  return deleteRowsWithMissingTranscripts(sessionsDb.getAllSessionsWithTranscriptPath()).length;
}

/**
 * The list routes sweep only the rows they are about to return. Sweeping the
 * whole table on every fetch blocked the event loop for seconds on a large
 * history - and the first fetch after a restart is the one the loading screen
 * waits on - while an orphan can only mislead a reader once it is listed.
 * Returns the ids it removed so the response can drop them too.
 */
export function pruneListedSessionsWithMissingTranscripts(sessionIds: readonly string[]): ReadonlySet<string> {
  if (sessionIds.length === 0) return new Set<string>();
  return new Set(deleteRowsWithMissingTranscripts(sessionsDb.getSessionsWithTranscriptPathByIds(sessionIds)));
}

function failureMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

async function scanProvider(provider: ReturnType<typeof providerRegistry.listProviders>[number], since: Date | undefined, recover: boolean): Promise<ProviderScan> {
  const repaired = recover ? await provider.sessionSynchronizer.recoverMissingSessions?.() ?? 0 : 0;
  return { provider: provider.id, processed: repaired + await provider.sessionSynchronizer.synchronize(since) };
}

function scanSummary(results: PromiseSettledResult<ProviderScan>[], pruned: number): SessionSynchronizeResult {
  const processedByProvider: Record<LLMProvider, number> = { gjc: 0 };
  const failures: string[] = [];
  for (const outcome of results) {
    if (outcome.status === 'fulfilled') processedByProvider[outcome.value.provider] = outcome.value.processed;
    else failures.push(failureMessage(outcome.reason));
  }
  return { processedByProvider, failures, pruned };
}

export const sessionSynchronizerService = {
  async synchronizeSessions(): Promise<SessionSynchronizeResult> {
    const since = scanStateDb.getLastScannedAt() ?? undefined;
    const completedAt = new Date();
    const recover = appConfigDb.get(MOVE_RECOVERY_KEY) !== 'true';
    const outcomes = await Promise.allSettled(providerRegistry.listProviders().map((provider) => scanProvider(provider, since, recover)));
    const summary = scanSummary(outcomes, pruneSessionsWithMissingTranscripts());
    if (summary.failures.length === 0) {
      scanStateDb.updateLastScannedAt(completedAt);
      if (recover) appConfigDb.set(MOVE_RECOVERY_KEY, 'true');
    } else {
      console.warn(`[Sessions] Skipping scan_state cursor advance because ${summary.failures.length} provider sync(s) failed.`);
    }
    return summary;
  },

  async reconcileProvider(provider: LLMProvider, signal?: AbortSignal): Promise<{ processed: number; sessionIds: string[] }> {
    const synchronizer = providerRegistry.resolveProvider(provider).sessionSynchronizer;
    if (!synchronizer.reconcile) throw new Error('Provider session reconciliation is unavailable.');
    return synchronizer.reconcile(scanStateDb.getLastScannedAt() ?? undefined, signal);
  },

  async synchronizeProviderFile(provider: LLMProvider, filePath: string, signal?: AbortSignal): Promise<{ provider: LLMProvider; indexed: boolean; sessionId: string | null }> {
    const sessionId = await providerRegistry.resolveProvider(provider).sessionSynchronizer.synchronizeFile(filePath, signal);
    return { provider, indexed: Boolean(sessionId), sessionId };
  },
};
