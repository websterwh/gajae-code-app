/** Text under the caret that can be completed with the existing file picker. */
export type FileMentionToken = { marker: number; query: string; kind: 'at' | 'path' };

/**
 * A bare absolute path becomes a file reference only after a directory separator
 * following its first segment (e.g. /mnt/). This preserves single-segment
 * runtime commands like /goal, /run and future GJC slash commands.
 */
export function isAbsolutePathReferenceToken(value: string): boolean {
  return /^\/[^/\s]+\/[^\s]*$/u.test(value);
}

export function findFileMentionToken(text: string, caret: number): FileMentionToken | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  // Require a word boundary so URLs, email addresses and division are not
  // mistaken for file references. @ continues to support relative paths.
  const match = /(?:^|\s)(@[^\s]*|\/[^/\s]+\/[^\s]*)$/u.exec(before);
  if (!match) return null;
  const token = match[1];
  const marker = before.length - token.length;
  return token.startsWith('@')
    ? { marker, query: token.slice(1), kind: 'at' }
    : { marker, query: token, kind: 'path' };
}
