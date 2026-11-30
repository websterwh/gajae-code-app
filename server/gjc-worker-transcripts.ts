import { chownSync, existsSync, readdirSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';

import { getGjcLiveSessionRoot } from './shared/utils.js';

function containedBy(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return pathFromRoot === '' || (!!pathFromRoot && !pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot));
}

type GjcSessionPathLookup = (sessionId: string) => Promise<string | undefined>;

async function sessionJsonlPath(sessionId: string): Promise<string | undefined> {
  const { sessionsDb } = await import('./modules/database/index.js');
  const session = sessionsDb.getSessionByProviderSessionId('gjc', sessionId)
    ?? sessionsDb.getSessionById(sessionId);
  return session?.provider === 'gjc' ? session.jsonl_path ?? undefined : undefined;
}

/**
 * Finds a session's transcript by id. The live root keeps sessions flat
 * (`<timestamp>_<id>.jsonl`); the legacy agent root nests them one directory
 * deep (one per working directory), so both layouts are searched.
 */
export function findGjcTranscript(root: string, providerSessionId: string): string | undefined {
  const suffix = `_${providerSessionId}.jsonl`;
  const direct = join(root, `${providerSessionId}.jsonl`);
  if (existsSync(direct)) return direct;
  const children = (directory: string) => {
    try {
      return readdirSync(directory, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const entry of children(root)) {
    if (entry.isFile() && entry.name.endsWith(suffix)) return join(root, entry.name);
    if (!entry.isDirectory()) continue;
    for (const child of children(join(root, entry.name))) {
      if (child.isFile() && child.name.endsWith(suffix)) return join(root, entry.name, child.name);
    }
  }
  return undefined;
}

/**
 * Makes a transcript appendable by this process.
 *
 * The runtime verifies owner-only permissions before every append and refuses
 * to write a session another user owns. A transcript written while the app ran
 * as a different user (an older image) therefore fails every resumed turn with
 * `owner_mismatch` even though the file is right there. Taking ownership is the
 * repair the runtime itself attempts for managed directories, so do the same
 * for the transcript and its sidecar directory; a process that may not perform
 * it reports the transcript as unusable, which starts a new session instead of
 * repeating that failure forever.
 */
export function ensureGjcTranscriptOwner(transcriptPath: string, uid = process.getuid?.()): boolean {
  if (uid === undefined) return true;
  const gid = process.getgid?.() ?? uid;
  for (const pathname of [transcriptPath, transcriptPath.replace(/\.jsonl$/u, '')]) {
    try {
      if (statSync(pathname).uid !== uid) chownSync(pathname, uid, gid);
    } catch {
      // A missing sidecar directory is normal; a refused chown is not, and the
      // readback below is what decides whether the run may resume.
    }
  }
  try {
    return statSync(transcriptPath).uid === uid;
  } catch {
    return false;
  }
}

/**
 * Whether this provider session can still be resumed. A recorded path that is
 * gone is searched for by id in the roots the app reads, and the row is
 * repointed at the file it finds - a transcript restored from a backup, or one
 * left behind when the app moved roots, still carries the conversation. Only a
 * transcript that is nowhere is a definite no.
 */
export async function resumableGjcTranscript(providerSessionId: string): Promise<boolean> {
  try {
    const { sessionsDb } = await import('./modules/database/index.js');
    const session = sessionsDb.getSessionByProviderSessionId('gjc', providerSessionId)
      ?? sessionsDb.getSessionById(providerSessionId);
    const stored = session?.provider === 'gjc' ? session.jsonl_path : undefined;
    if (stored && existsSync(stored)) {
      // An existing transcript can still be owned by another user: an older
      // image wrote it under a different uid. Taking ownership only on the
      // found-by-id fallback below left the ordinary stored path resuming into
      // `owner_mismatch` on every turn.
      if (ensureGjcTranscriptOwner(stored)) return true;
      console.warn(`[GJC] Cannot resume ${providerSessionId}: its transcript is owned by another user.`);
      return false;
    }
    const found = findGjcTranscript(getGjcLiveSessionRoot(), providerSessionId)
      ?? findGjcTranscript(join(homedir(), '.gjc', 'agent', 'sessions'), providerSessionId);
    if (!found) return false;
    if (!ensureGjcTranscriptOwner(found)) {
      console.warn(`[GJC] Cannot resume ${providerSessionId}: its transcript is owned by another user.`);
      return false;
    }
    // The row still names the old location, so the resumed run would resolve
    // the wrong session root. Repointing it also keeps later turns cheap.
    if (session && found !== stored) sessionsDb.updateSessionJsonlPath(session.session_id, found);
    return true;
  } catch {
    // An unreadable store is not proof the history is gone; keep resuming.
    return true;
  }
}

export async function resolveGjcResumeSessionLocation(
  sessionId: string,
  liveSessionRoot: string,
  lookup: GjcSessionPathLookup = sessionJsonlPath,
): Promise<{ sessionRoot: string; transcriptPath: string } | undefined> {
  try {
    const sessionPath = await realpath(await lookup(sessionId) ?? '');
    const sessionDirectory = dirname(sessionPath);
    const roots = [
      join(homedir(), '.gjc', 'agent', 'sessions'),
      liveSessionRoot,
    ];
    for (const root of roots) {
      try {
        const canonicalRoot = await realpath(root);
        // SessionManager.list() scans only the supplied directory. Managed
        // sessions live one level below the global sessions root, so returning
        // that global root makes every historical resume look missing.
        if (containedBy(canonicalRoot, sessionPath)) return { sessionRoot: sessionDirectory, transcriptPath: sessionPath };
      } catch {
        // A missing or inaccessible allowlist root cannot contain a resumable session.
      }
    }
  } catch {
    // Session metadata is advisory; preserve the live-root fallback.
  }
  return undefined;
}


export async function resolveGjcResumeSessionRoot(
  sessionId: string,
  liveSessionRoot: string,
  lookup: GjcSessionPathLookup = sessionJsonlPath,
): Promise<string | undefined> {
  return (await resolveGjcResumeSessionLocation(sessionId, liveSessionRoot, lookup))?.sessionRoot;
}
