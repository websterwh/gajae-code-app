export type VoiceRange = { start: number; end: number; revision: number };

/** One replaceable live phrase, anchored to the user's selection. Clicking
 * commits words already shown and starts the next phrase at the new caret. */
export class VoiceDraftInsertion {
  constructor(readonly owner = '') {}

  value = '';
  active = false;
  start = 0;
  end = 0;
  original = '';
  committed = '';
  transcript = '';
  revision = 0;

  anchor(value: string, start = value.length, end = start, commit = false) {
    this.value = value;
    this.active = true;
    this.start = Math.max(0, Math.min(start, value.length));
    this.end = Math.max(this.start, Math.min(end, value.length));
    this.original = value.slice(this.start, this.end);
    if (commit) this.committed = this.transcript;
  }

  insert(value: string, transcript: string) {
    if (!this.active) this.anchor(value);
    this.transcript = transcript.trim();
    let remaining = this.transcript;
    if (this.committed) {
      // Providers may revise capitalization/punctuation in an earlier phrase.
      // Once the user relocates the caret, that phrase belongs to their draft.
      const words = this.committed.split(/\s+/u).length;
      remaining = this.transcript.toLowerCase().startsWith(this.committed.toLowerCase())
        ? this.transcript.slice(this.committed.length).trimStart()
        : this.transcript.split(/\s+/u).slice(words).join(' ');
    }
    const before = value.slice(0, this.start);
    const after = value.slice(this.end);
    const leading = remaining && before && !/\s$/u.test(before) ? ' ' : '';
    const trailing = remaining && after && !/^[\s.,!?;:)]/u.test(after) ? ' ' : '';
    const inserted = remaining ? `${leading}${remaining}${trailing}` : this.original;
    this.end = this.start + inserted.length;
    this.value = before + inserted + after;
    return { value: this.value, range: { start: this.start, end: this.end, revision: ++this.revision } };
  }

  reset(value: string) {
    if (!this.active) return value;
    this.active = false;
    return value.slice(0, this.start) + this.original + value.slice(this.end);
  }
}

/** RMS is time-domain data: AnalyserNode.smoothingTimeConstant does not smooth
 * it. Use a time-based envelope with a near-immediate attack and a short, smooth release. */
export function smoothVoiceLevel(previous: number, target: number, elapsedMs: number): number {
  const bounded = Math.max(0, Math.min(1, target));
  const time = bounded > previous ? 6 : 65;
  return previous + (bounded - previous) * (1 - Math.exp(-Math.max(0, elapsedMs) / time));
}
