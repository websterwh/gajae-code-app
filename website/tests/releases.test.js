import assert from 'node:assert/strict';
import test from 'node:test';
import { DOWNLOADS, RELEASE, RELEASES_URL, buildDownloads, releaseFromTag, COMPANION_PLATFORMS } from '../src/releases.js';

test('pins the verified companion release independently of the Docker image', () => {
  assert.equal(RELEASE.tag, 'agent-desktop-companion-v0.1.1');
  assert.equal(RELEASE.version, '0.1.1');
  assert.equal(RELEASE.publishedLabel, '2026-11-09');
  assert.deepEqual(DOWNLOADS.archives.map(a => a.target).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64']);
  for (const archive of DOWNLOADS.archives) {
    assert.ok(archive.href.startsWith(RELEASES_URL + '/download/' + RELEASE.tag + '/'));
    assert.ok(archive.href.endsWith('gajae-agent-desktop-companion-' + archive.target + '.tar.gz'));
  }
  assert.equal(DOWNLOADS.checksumHref, RELEASES_URL + '/download/' + RELEASE.tag + '/SHA256SUMS');
});

test('only accepts stable companion release tags and valid dates', () => {
  const release = releaseFromTag(' agent-desktop-companion-v9.9.9 ', '2031-01-02');
  assert.deepEqual(release, { version: '9.9.9', tag: 'agent-desktop-companion-v9.9.9', publishedLabel: '2031-01-02' });
  for (const tag of ['v2.0.0-beta.20', 'agent-desktop-companion-dev-abc', 'latest', 'agent-desktop-companion-v1.2.3-rc.1', '']) {
    assert.equal(releaseFromTag(tag), null);
  }
  for (const label of [undefined, '', '2031-1-2', '2031-02-29']) {
    assert.equal(releaseFromTag(release.tag, label).publishedLabel, RELEASE.publishedLabel);
  }
  const downloads = buildDownloads(release);
  assert.equal(downloads.archives.length, COMPANION_PLATFORMS.length);
  for (const archive of downloads.archives) assert.ok(archive.href.includes('/download/' + release.tag + '/'));
  assert.ok(downloads.checksumHref.includes('/download/' + release.tag + '/'));
});
