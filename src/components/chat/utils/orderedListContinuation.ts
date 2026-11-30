/** Continue an ordered Markdown list only at the end of its current line. */
export function orderedListContinuation(value: string, start: number, end: number): { start: number; end: number; text: string } | null {
  if (start !== end || (start < value.length && value[start] !== '\n')) return null;
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  // Do not turn numbered code samples into lists.
  let fence: string | null = null;
  for (const line of value.slice(0, lineStart).split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (!marker) continue;
    if (!fence) fence = marker[1];
    else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
  }
  if (fence) return null;
  const match = /^([ \t]*)(\d{1,9})([.)])(?:[ \t]+(.*))?$/u.exec(value.slice(lineStart, start));
  if (!match) return null;
  const [, indent, number, delimiter, content = ''] = match;
  // An empty marker ends the list, leaving a blank line rather than another marker.
  if (!content.trim()) return { start: lineStart, end, text: '' };
  const next = Number(number) + 1;
  if (next > 999999999) return null;
  return { start, end, text: `\n${indent}${next}${delimiter} ` };
}
