export interface MentionableFile { name: string; path: string; relativePath?: string; type?: 'file' | 'directory'; }

/** Prefer the filename the user is typing over incidental path matches. */
export function rankFiles(files: readonly MentionableFile[], query: string): MentionableFile[] {
  const needle = query.toLowerCase();
  const matches: Array<{ file: MentionableFile; score: number }> = [];
  for (const file of files) {
    const name = file.name.toLowerCase();
    const path = file.path.toLowerCase();
    const score = !needle ? 0
      : name === needle || path === needle ? 0
      : name.startsWith(needle) ? 1
      : path.startsWith(needle) ? 2
      : name.includes(needle) ? 3
      : path.includes(needle) ? 4
      : -1;
    if (score >= 0) matches.push({ file, score });
  }
  // Rank before truncating: a root-level exact match must not disappear
  // behind the first ten files of a depth-first traversal.
  return matches.sort((a, b) => a.score - b.score
    || a.file.path.split('/').length - b.file.path.split('/').length
    || a.file.name.localeCompare(b.file.name)
    || a.file.path.localeCompare(b.file.path)).slice(0, 10).map(({ file }) => file);
}
