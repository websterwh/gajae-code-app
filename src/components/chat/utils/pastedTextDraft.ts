/** Keep the compact display and pasted content in the same durable draft.
 * Ordinary drafts retain their existing plain-text storage format.
 */
const PREFIX = '\u0000gjc-paste-v1:';
export type PastedTextBlock = { id: string; text: string };
export type PastedTextDraft = { input: string; blocks: PastedTextBlock[] };

export function shouldCollapsePaste(text: string): boolean {
  return text.length >= 1000 || text.split('\n').length >= 15;
}
export function decodePastedTextDraft(raw: string): PastedTextDraft {
  if (raw.startsWith(PREFIX)) {
    try {
      const parsed = JSON.parse(raw.slice(PREFIX.length)) as PastedTextDraft;
      if (typeof parsed.input === 'string' && Array.isArray(parsed.blocks)
        && parsed.blocks.every((block) => block && typeof block.id === 'string' && typeof block.text === 'string')) return parsed;
    } catch { /* Treat malformed data as ordinary text; never drop it. */ }
  }
  return { input: raw, blocks: [] };
}
export function encodePastedTextDraft(draft: PastedTextDraft): string {
  return draft.blocks.length || draft.input.startsWith(PREFIX) ? PREFIX + JSON.stringify(draft) : draft.input;
}
export function fullPastedText(draft: PastedTextDraft): string {
  return [draft.input, ...draft.blocks.map((block) => block.text)].filter((text) => text.length > 0).join('\n\n');
}
