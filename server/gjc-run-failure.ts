/**
 * Why a GJC run failed, in words the chat can show.
 *
 * The worker protocol carries fixed codes, never provider text: the provider's
 * own message already reaches the transcript as its error row, and this module
 * only decides which fixed sentence describes the cause. A run the classifier
 * cannot place is still the run's failure, not the worker's - the generic
 * "worker failed" text used to send operators after a process that was fine.
 */
export const GJC_RUN_FAILED_CODE = 'run_failed';
export const GJC_RUN_FAILED_MESSAGE = 'GJC run failed.';
export const GJC_USAGE_LIMIT_CODE = 'usage_limit';
export const GJC_USAGE_LIMIT_MESSAGE = "The provider's usage limit was reached. Wait for it to reset or switch models.";
export const GJC_AUTH_FAILED_CODE = 'auth_failed';
export const GJC_AUTH_FAILED_MESSAGE = 'The provider rejected the saved sign-in. Sign in again.';
export const GJC_SESSION_BUSY_CODE = 'session_busy';
export const GJC_SESSION_BUSY_MESSAGE = 'This session is already running in another job. Wait for it to finish, then send the message again.';
export const GJC_TRANSCRIPT_OWNER_CODE = 'transcript_owner';
export const GJC_TRANSCRIPT_OWNER_MESSAGE = 'The session transcript belongs to another user on the app server. Fix its ownership or start a new session.';
export const GJC_RETRY_UNAVAILABLE_CODE = 'retry_unavailable';
export const GJC_RETRY_UNAVAILABLE_MESSAGE = 'This turn cannot be retried. Send a new message instead.';

export type GjcRunFailureKind = 'usage_limit' | 'auth' | 'session_busy' | 'transcript_owner' | 'retry_unavailable';

// The transcript guard runs before every append. A file written by another uid
// rejects the turn with `owner_mismatch` while the file itself is intact.
const TRANSCRIPT_OWNER = /owner_mismatch|owner-only security rejected/i;
// The SDK refuses to construct the same session twice in one worker.
const SESSION_BUSY = /already held by another live async job manager|session .* is already (?:open|active|running)/i;
// A retry with nothing to continue; sending a new message is the way forward.
const RETRY_UNAVAILABLE = /no failed or interrupted turn to retry|the retry did not start|this turn could not be continued/i;
const USAGE_LIMIT = /usage limit|quota|out of credits|credit balance|billing|rate limit|\b429\b/i;
const AUTH_FAILED = /unauthori[sz]ed|authentication|invalid api key|api key.*invalid|sign in|log ?in|\b401\b/i;

/** Whether an untrusted `failureKind` field names a cause this module knows. */
export function isGjcRunFailureKind(value: unknown): value is GjcRunFailureKind {
  return value === 'usage_limit' || value === 'auth' || value === 'session_busy'
    || value === 'transcript_owner' || value === 'retry_unavailable';
}

/** Classifies provider error text; the text itself never leaves the worker. */
export function classifyGjcRunFailure(text: unknown): GjcRunFailureKind | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  if (TRANSCRIPT_OWNER.test(text)) return 'transcript_owner';
  if (SESSION_BUSY.test(text)) return 'session_busy';
  if (RETRY_UNAVAILABLE.test(text)) return 'retry_unavailable';
  if (USAGE_LIMIT.test(text)) return 'usage_limit';
  if (AUTH_FAILED.test(text)) return 'auth';
  return null;
}

const BY_KIND = {
  usage_limit: { code: GJC_USAGE_LIMIT_CODE, message: GJC_USAGE_LIMIT_MESSAGE },
  auth: { code: GJC_AUTH_FAILED_CODE, message: GJC_AUTH_FAILED_MESSAGE },
  session_busy: { code: GJC_SESSION_BUSY_CODE, message: GJC_SESSION_BUSY_MESSAGE },
  transcript_owner: { code: GJC_TRANSCRIPT_OWNER_CODE, message: GJC_TRANSCRIPT_OWNER_MESSAGE },
  retry_unavailable: { code: GJC_RETRY_UNAVAILABLE_CODE, message: GJC_RETRY_UNAVAILABLE_MESSAGE },
} as const;

export function gjcRunFailure(kind: GjcRunFailureKind | null | undefined): { code: string; message: string } {
  return (kind ? BY_KIND[kind] : null) ?? { code: GJC_RUN_FAILED_CODE, message: GJC_RUN_FAILED_MESSAGE };
}
