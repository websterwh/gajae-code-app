import semver from 'semver';

/** Registry/GitHub SemVer only; Debian and Python use their own authorities. */
export function isNewerRelease(latest, current) {
  const next = typeof latest === 'string' ? semver.valid(latest.trim()) : null;
  const installed = typeof current === 'string' ? semver.valid(current.trim()) : null;
  return Boolean(next && installed && semver.gt(next, installed));
}
