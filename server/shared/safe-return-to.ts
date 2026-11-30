/** Permit only a same-origin relative path; reject URL-parser normalization
 * of backslashes and control characters before returning a redirect target. */
export function safeReturnTo(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().slice(0, 2048) : '';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/login')) return '/';
  if ([...raw].some(character => character === '\\' || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return '/';
  try {
    const base = 'https://gajae.invalid';
    if (new URL(raw, base).origin !== base) return '/';
  } catch {
    return '/';
  }
  return raw;
}
