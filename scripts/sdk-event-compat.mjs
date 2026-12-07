/** Only accept a known, backwards-compatible diagnostic on the exact event.
 * Both arguments are normalized TypeScript token strings. No version guesses,
 * no broad optional-field exemption and no automatic acceptance of other drift.
 */
export function isReviewedEventChange(union, event, previous, current) {
  if (union !== 'AgentSessionEvent' || event !== 'auto_compaction_end'
    || typeof previous !== 'string' || typeof current !== 'string') return false;
  const diagnostic = ' publicationError ? : unknown ;';
  const anchor = 'errorMessage ? : string ;';
  const withoutDiagnostic = source => {
    if (source.split(diagnostic).length !== 2 || source.split(anchor).length !== 2
      || !source.includes(anchor + diagnostic)) return null;
    return source.replace(anchor + diagnostic, anchor);
  };
  return withoutDiagnostic(previous) === current || withoutDiagnostic(current) === previous;
}
