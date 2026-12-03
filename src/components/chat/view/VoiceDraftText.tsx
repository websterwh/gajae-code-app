import { useState, type ReactNode } from 'react';

import type { VoiceRange } from '../utils/voiceDraft';

/** Paints only newly arrived/revised speech with a short fade. The editable
 * textarea still contains the complete text immediately; no typing delay. */
export function VoiceDraftText({ text, range, renderText }: { text: string; range: VoiceRange; renderText: (text: string) => ReactNode }) {
  const [previous, setPrevious] = useState({ text, revision: range.revision, start: range.start });
  let start = previous.start;
  if (previous.revision !== range.revision || previous.text !== text) {
    start = range.start;
    while (start < range.end && start < previous.text.length && text[start] === previous.text[start]) start++;
    setPrevious({ text, revision: range.revision, start });
  }
  return <>{renderText(text.slice(0, start))}<span key={range.revision} data-voice-words className="voice-words-enter">{text.slice(start, range.end)}</span>{renderText(text.slice(range.end))}</>;
}
