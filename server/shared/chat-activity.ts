/**
 * Process-wide "someone is actively chatting" clock. A chat send/steer is the
 * only signal that counts: viewing the sidebar, polling, or an idle open tab
 * does not keep the server "active" for the purposes gated on this.
 */
let lastChatActivityAt = Date.now();

export function recordChatActivity(now: number = Date.now()): void {
  if (now > lastChatActivityAt) lastChatActivityAt = now;
}

export function msSinceLastChatActivity(now: number = Date.now()): number {
  return Math.max(0, now - lastChatActivityAt);
}

/** Test-only: restores a known clock value between assertions. */
export function resetChatActivityForTests(at: number): void {
  lastChatActivityAt = at;
}
