/** Fixed-window per-address limiter with bounded storage. Active entries are never
 * evicted to admit new addresses; that would reset their attempt budget. */
export function createAuthAttemptLimiter(windowMs: number, maxAttempts: number, maxEntries = 5_000) {
  const entries = new Map<string, { count: number; resetAt: number }>();
  let nextSweep = 0;
  return (address: string, now = Date.now()): boolean => {
    if (now >= nextSweep) {
      for (const [key, value] of entries) {
        if (value.resetAt <= now) entries.delete(key);
      }
      nextSweep = now + Math.min(windowMs, 30_000);
    }
    const key = address || 'unknown';
    const entry = entries.get(key);
    if (entry && entry.resetAt > now) {
      entry.count = Math.min(entry.count + 1, maxAttempts + 1);
      return entry.count <= maxAttempts;
    }
    if (!entry && entries.size >= maxEntries) return false;
    entries.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  };
}
