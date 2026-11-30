/* global __GAJAE_WEBSITE_RELEASE_PUBLISHED_LABEL__, __GAJAE_WEBSITE_RELEASE_TAG__ */

export const PRODUCT_NAME = 'Gajae Code App';
export const REPOSITORY_URL = 'https://github.com/websterwh/gajae-code-app';
export const RELEASES_URL = `${REPOSITORY_URL}/releases`;
export const ISSUES_URL = `${REPOSITORY_URL}/issues`;
export const LICENSE_URL = `${REPOSITORY_URL}/blob/main/LICENSE`;
export const DOCKER_IMAGE_URL = 'https://github.com/websterwh/gajae-code-app/pkgs/container/gajae-app-docker';
export const DOCKER_DOCS_URL = `${REPOSITORY_URL}/blob/main/deploy/docker/README.md`;
export const COMPANION_DOCS_URL = `${REPOSITORY_URL}/blob/main/docs/REMOTE-CUA-COMPANION.md`;
export const GAJAE_CODE_URL = 'https://github.com/devswha/gajae-code';

// Verified published companion release. The Docker image tracks main independently.
const CHECKED_IN_RELEASE = {
  version: '0.1.1',
  tag: 'agent-desktop-companion-v0.1.1',
  publishedLabel: '2026-11-09',
};

export const COMPANION_PLATFORMS = [
  { platform: 'macOS', architecture: 'Apple Silicon', target: 'darwin-arm64' },
  { platform: 'macOS', architecture: 'Intel', target: 'darwin-x64' },
  { platform: 'Linux', architecture: 'x64', target: 'linux-x64' },
  { platform: 'Linux', architecture: 'ARM64', target: 'linux-arm64' },
  { platform: 'Windows', architecture: 'x64', target: 'windows-x64' },
];

export function archiveName(target) {
  return `gajae-agent-desktop-companion-${target}.tar.gz`;
}

function isPublishedLabel(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().startsWith(value);
}

export function releaseFromTag(releaseTag, publishedLabel) {
  const tag = typeof releaseTag === 'string' ? releaseTag.trim() : '';
  const match = /^agent-desktop-companion-v(\d+\.\d+\.\d+)$/.exec(tag);
  if (!match) return null;
  return { version: match[1], tag, publishedLabel: isPublishedLabel(publishedLabel) ? publishedLabel : CHECKED_IN_RELEASE.publishedLabel };
}

function buildReleaseOverride() {
  if (typeof __GAJAE_WEBSITE_RELEASE_TAG__ !== 'string') return null;
  const publishedLabel = typeof __GAJAE_WEBSITE_RELEASE_PUBLISHED_LABEL__ === 'string'
    ? __GAJAE_WEBSITE_RELEASE_PUBLISHED_LABEL__
    : undefined;
  return releaseFromTag(__GAJAE_WEBSITE_RELEASE_TAG__, publishedLabel);
}

export const RELEASE = buildReleaseOverride() ?? CHECKED_IN_RELEASE;

export function buildDownloads(release = RELEASE) {
  const base = `${RELEASES_URL}/download/${release.tag}`;
  return {
    tagUrl: `${RELEASES_URL}/tag/${release.tag}`,
    checksumHref: `${base}/SHA256SUMS`,
    archives: COMPANION_PLATFORMS.map((platform) => ({
      ...platform,
      href: `${base}/${archiveName(platform.target)}`,
    })),
  };
}

export const DOWNLOADS = buildDownloads();
