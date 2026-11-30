import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { MEDIA, RECORDED_VERSION, renderLandingPage } from '../src/page.js';
import { LANDING_PAGE_MARKER, injectLandingPage } from '../src/prerender.js';
import {
  DOWNLOADS,
  GAJAE_CODE_URL,
  RELEASE,
  REPOSITORY_URL,
  buildDownloads,
} from '../src/releases.js';

const PUBLIC_DIR = new URL('../public/', import.meta.url);
const INDEX_HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const MAIN_JS = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const STYLES = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const SOURCES = ['page.js', 'prerender.js', 'main.js'].map((file) =>
  readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'),
);

/** Every file under a directory of website/public, as a path relative to public/. */
function publicFiles(dir) {
  const publicRoot = fileURLToPath(PUBLIC_DIR);
  return readdirSync(join(publicRoot, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(publicRoot, join(entry.parentPath ?? entry.path, entry.name)).split(sep).join('/'));
}

function section(html, id) {
  const match = html.match(new RegExp(`<section[^>]*id="${id}"[^>]*>([\\s\\S]*?)</section>`));
  assert.ok(match, `section #${id} exists`);
  return match[1];
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function visibleText(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

/** Every local file the markup points at: src, srcset, poster, href and data-film-src. */
function localReferences(html) {
  const refs = new Set();
  for (const [, attr, value] of html.matchAll(/\b(src|srcset|poster|data-poster|href|data-film-src)="([^"]+)"/g)) {
    const candidates = attr === 'srcset' ? value.split(',').map((part) => part.trim().split(/\s+/)[0]) : [value];
    for (const candidate of candidates) {
      if (/^(?:https?:|mailto:|#|data:)/.test(candidate) || candidate.startsWith('./src/')) continue;
      refs.add(candidate.replace(/^\.\//, ''));
    }
  }
  return [...refs];
}

test('advertises only the active Docker and companion distribution paths', () => {
  const html = renderLandingPage();
  assert.match(html, /Deploy with Docker/);
  assert.match(html, /id="download"/);
  const hrefs = [...html.matchAll(/href="([^"]*\/releases\/download\/[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs.sort(), [...DOWNLOADS.archives.map((a) => a.href), DOWNLOADS.checksumHref].sort());
  assert.doesNotMatch(html, /gajae-app-desktop-|gajae-app-server-|\.dmg|Gatekeeper|notarized|standalone desktop|desktop app|macos-install/i);
  assert.match(html, /Docker Compose quick start/);
});

test('makes Docker primary and links the companion separately', () => {
  const html = renderLandingPage();
  const hero = section(html, 'top');
  const primary = hero.slice(hero.indexOf('class="cta-row"'), hero.indexOf('class="platform-note"'));
  assert.match(hero, /A self-hosted coding workspace powered by Gajae Code/);
  assert.match(primary, /href="#self-host"/);
  assert.match(primary, /Deploy with Docker/);
  assert.match(hero, /href="#download">Remote companion/);
  assert.ok(hero.includes('href="' + GAJAE_CODE_URL + '">About Gajae Code</a>'));
  assert.ok(hero.includes('href="' + REPOSITORY_URL + '">Source code</a>'));
  assert.match(hero, /Self-hosted · Docker · main/);
  const header = html.slice(html.indexOf('<header class="site-header"'), html.indexOf('</header>'));
  assert.match(header, /href="#download">Companion<\/a>/);
  assert.match(header, /href="#self-host">Get started<\/a>/);
});

test('shows all five companion archives, and clearly separates their role from the server', () => {
  const html = renderLandingPage();
  const companion = section(html, 'download');
  assert.match(companion, /No companion is needed for ordinary browser-based coding sessions/);
  assert.match(companion, /SHA256SUMS/);
  for (const archive of DOWNLOADS.archives) {
    assert.ok(companion.includes('href="' + archive.href + '"'));
    assert.ok(companion.includes('aria-label="Download companion for ' + archive.platform + ' ' + archive.architecture + '"'));
  }
  const server = section(html, 'self-host');
  assert.match(server, /ghcr\.io\/websterwh\/gajae-app-docker:latest/);
  assert.match(server, /Set API_KEY in \.env/);
  assert.match(server, /docker compose up -d --no-build/);
  assert.match(companion, /Settings → Automation → Remote devices/);
  for (const id of ['top', 'download', 'self-host', 'product', 'faq']) {
    assert.equal(section(html, id).includes('<section'), false);
  }
});

test('every in-page link, label and accessibility reference has a unique target', () => {
  const html = renderLandingPage();
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const [, target] of html.matchAll(/(?:href="#|aria-describedby="|aria-labelledby="|for=")([^"]+)"/g)) {
    assert.ok(ids.includes(target), `#${target} exists`);
  }
  assert.equal(html.includes('linux-download'), false);
  assert.match(html, /href="#main"/);
});

test('keeps page and social metadata aligned with the self-hosted app', () => {
  const html = INDEX_HTML;
  assert.match(html, /<title>Gajae Code App — Self-hosted coding workspace for Gajae Code<\/title>/);
  assert.match(html, /property="og:title" content="Gajae Code App — Self-hosted coding workspace for Gajae Code"/);
  assert.match(html, /name="twitter:title" content="Gajae Code App — Self-hosted coding workspace for Gajae Code"/);
  assert.match(html, /Run Gajae Code on your own server with Docker/);
  assert.equal(html.includes('with a desktop'), false);
  assert.match(html, /property="og:image" content="https:\/\/websterwh\.github\.io\/gajae-code-app\/media\/og\/og-image\.jpg"/);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /name="twitter:image" content="https:\/\/websterwh\.github\.io\/gajae-code-app\/media\/og\/og-image\.jpg"/);
  assert.match(html, /name="theme-color" content="#0D0B09"/);
  assert.ok(existsSync(new URL('media/og/og-image.jpg', PUBLIC_DIR)), 'the og:image file ships with the site');
  assert.equal(html.includes('screenshots/'), false);
});

test('prerenders into index.html and preloads the self-hosted sans', () => {
  assert.match(INDEX_HTML, new RegExp(`<div id="app">${escapeRegExp(LANDING_PAGE_MARKER)}</div>`));
  assert.match(
    INDEX_HTML,
    /<link rel="preload" href="\.\/fonts\/GajaeWebSans-Variable-latin\.woff2" as="font" type="font\/woff2" crossorigin \/>/,
  );
  assert.doesNotMatch(INDEX_HTML, /fonts\.googleapis|fonts\.gstatic|cdn\.|unpkg/);
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /font-family: "Gajae Web Sans";/);
  assert.match(css, /font-family: "Geist Mono";/);
  assert.doesNotMatch(css, /@import|url\(\s*["']?(?:https?:)?\/\//, 'no external CSS requests');
});

test('prerender selects a verified companion release without changing the Docker hero', () => {
  const html = injectLandingPage(INDEX_HTML, { releaseTag: 'agent-desktop-companion-v9.9.9', publishedLabel: '2031-01-02' });
  assert.equal(html.includes(LANDING_PAGE_MARKER), false);
  const overridden = buildDownloads({ version: '9.9.9', tag: 'agent-desktop-companion-v9.9.9' });
  assert.ok(html.includes('href="' + overridden.archives[0].href + '"'));
  assert.ok(html.includes('v9.9.9 · 2031-01-02'));
  assert.ok(html.includes('recorded in v' + RECORDED_VERSION));
  assert.match(section(html, 'top'), /Self-hosted · Docker · main/);
  const fallback = injectLandingPage(INDEX_HTML, { releaseTag: 'v2.0.0-beta.20' });
  assert.ok(fallback.includes('href="' + DOWNLOADS.archives[0].href + '"'));
  assert.throws(() => injectLandingPage('<html></html>'), /marker/);
});

test('describes current fork features with no upstream application downloads', () => {
  const html = renderLandingPage();
  for (const feature of ['OIDC', 'MemPalace', 'web push', 'Telegram', 'MCP', 'Android SDK', 'streaming voice transcription', 'scoped Git actions', 'Aside and Ego']) {
    assert.ok(html.includes(feature), feature);
  }
  assert.doesNotMatch(html, /github\.com\/devswha\/gajae-code-app/);
  assert.match(html, /Earlier UI demonstration/);
});

test('every media file the page references exists in website/public', () => {
  const html = renderLandingPage();
  const refs = [...localReferences(html), ...localReferences(INDEX_HTML)];
  assert.ok(refs.length >= 8, 'the page references its media');
  const missing = refs.filter((ref) => !existsSync(new URL(ref, PUBLIC_DIR)));
  assert.deepEqual(missing, [], 'every referenced file is in website/public');
  for (const ref of refs.filter((path) => path.startsWith('media/'))) {
    assert.ok(statSync(new URL(ref, PUBLIC_DIR)).size < 15 * 1024 * 1024, `${ref} is under 15 MB`);
  }
  // Serve the webp mascot, never the heavy PNGs; the pixel wordmark on dark uses its dark variant.
  assert.equal(html.includes('mascot.png'), false);
  assert.equal(html.includes('mascot-600.png'), false);
  assert.ok(html.includes('brand/wordmark-pixel-on-dark.webp'));
  assert.equal(html.includes('brand/wordmark-pixel.webp'), false);
});

test('videos are muted inline loops with posters that never autoplay from markup', () => {
  const html = renderLandingPage();
  const videos = [...html.matchAll(/<video\b[^>]*>/g)].map((match) => match[0]);
  assert.equal(videos.length, 3, 'responsive hero pair and on-demand film only');
  for (const video of videos) {
    assert.match(video, /\bmuted\b/, video);
    assert.match(video, /\bplaysinline\b/, video);
    assert.match(video, /\b(?:data-)?poster="\.\/media\/[^"]+"/, video);
    assert.match(video, /\baria-label="[^"]{20,}"/, video);
    assert.doesNotMatch(video, /\bautoplay\b/, video);
    assert.match(video, /\bwidth="\d+" height="\d+"/, video);
  }
  const loops = videos.filter((video) => video.includes('data-loop'));
  assert.equal(loops.length, videos.length - 1);
  for (const video of loops) {
    assert.match(video, /\bloop\b/);
    assert.match(video, /preload="none"/, video);
  }
  // Only the desktop hero window paints its poster eagerly. Every other poster is lazy
  // (data-poster, set by main.js near the viewport) with a <noscript> image as the no-JS stand-in.
  const eager = videos.filter((video) => /\sposter="/.test(video));
  assert.equal(eager.length, 1);
  assert.match(eager[0], new RegExp(`poster="\\./${escapeRegExp(MEDIA.hero.poster)}"`));
  const lazyLoops = loops.filter((video) => video.includes('data-poster='));
  assert.equal(lazyLoops.length, loops.length - 1);
  assert.equal((html.match(/<noscript><img class="loop-fallback"/g) ?? []).length, lazyLoops.length);
  // The film loads only when its dialog opens: no src, no <source>, preload none, native controls.
  const film = html.match(/<video class="film-video"[^>]*><\/video>/);
  assert.ok(film, 'film video is empty until opened');
  assert.doesNotMatch(film[0], /\ssrc=/);
  assert.doesNotMatch(film[0], /\sposter=/, 'the closed dialog does not fetch the film poster');
  assert.match(film[0], /\bcontrols\b/);
  assert.match(film[0], /preload="none"/);
  assert.match(film[0], new RegExp(`data-film-src="\\./${escapeRegExp(MEDIA.film.mp4)}"`));
  assert.match(html, /<dialog class="film-dialog" id="film-dialog" aria-labelledby="film-dialog-title">/);
  // Without JavaScript the film trigger is a plain link to the file.
  assert.match(html, new RegExp(`href="\\./${escapeRegExp(MEDIA.film.mp4)}" data-film-open`));
});

test('keeps essential feature and remote access information without repeating sections', () => {
  const html = renderLandingPage();
  const product = section(html, 'product');
  assert.equal((product.match(/<article class="tile"/g) ?? []).length, 6);
  assert.match(product, /Ask, Auto-approve edits or Bypass \(default\)/);
  assert.match(section(html, 'faq'), /VPN or tailnet/);
  assert.doesNotMatch(html, /id="(?:phone|film|capabilities|fork-features|outro)"|class="chapters"/);
  assert.ok(html.indexOf('id="self-host"') < html.indexOf('id="product"'));
  assert.doesNotMatch(visibleText(html), /testimonial|trusted by|\d[\d,]*\+? (?:users|downloads|stars)/i);
});

test('names no retired or upstream identities', () => {
  const html = renderLandingPage();
  const legacyToken = ['cloud', 'cli'].join('');
  const upstreamName = ['Claude', 'Code', 'UI'].join(' ');
  for (const source of [html, INDEX_HTML]) {
    assert.equal(source.toLowerCase().includes(legacyToken), false);
    assert.equal(source.includes(upstreamName), false);
    assert.equal(source.includes('Sol'), false, 'no case-sensitive "Sol" (catches Solid, Solution, Solo)');
    assert.equal(source.includes('Daymark'), false);
    assert.doesNotMatch(source, /AGPL/);
  }
});

test('lists film chapters as seek points only when the film provides them', () => {
  assert.equal(renderLandingPage().includes('film-chapters'), false);
  const html = renderLandingPage({ filmChapters: [{ t: 4.2, title: 'Pick the model. Set the depth.' }, { t: 71, title: 'Outro' }] });
  assert.match(html, /data-film-seek="4\.2"><span class="film-chapter-time">0:04<\/span><span>Pick the model\. Set the depth\.<\/span>/);
  assert.match(html, /<span class="film-chapter-time">1:11<\/span>/);
});

test('the film starts playing when its dialog opens, without waiting on metadata first', () => {
  // With preload="none", nothing loads until play() or load(), so gating play() on
  // loadedmetadata leaves the film on its poster forever.
  const open = MAIN_JS.slice(MAIN_JS.indexOf('function openFilm('), MAIN_JS.indexOf('function restoreLoops('));
  assert.ok(open.length > 0, 'openFilm exists');
  assert.match(open, /playFilm\(\)/);
  assert.doesNotMatch(open, /addEventListener\('loadedmetadata', start/);
  assert.match(MAIN_JS, /function playFilm\(\) \{\s*const attempt = filmVideo\.play\(\);/);
  // The current chapter is announced: aria-current="" would read as false.
  assert.match(MAIN_JS, /setAttribute\('aria-current', 'true'\)/);
  assert.doesNotMatch(MAIN_JS, /toggleAttribute\('aria-current'/);
});

test('the retired beta.7 screenshots no longer ship with the site', () => {
  assert.equal(existsSync(new URL('screenshots', PUBLIC_DIR)), false);
});

test('controls are hidden until enhanced, named apart, and scrollable code is focusable', () => {
  assert.match(STYLES, /\[hidden\] \{\s*display: none !important;/);
  const html = renderLandingPage();
  const names = [...html.matchAll(/data-media-toggle data-media-name="([^"]+)" hidden aria-label="Pause \1"/g)].map((m) => m[1]);
  assert.equal(names.length, [...html.matchAll(/data-media-toggle/g)].length, 'every toggle has a name');
  assert.equal(new Set(names).size, names.length, 'toggle names are distinct');
  for (const pre of html.match(/<pre\b[^>]*>/g)) {
    assert.match(pre, /tabindex="0" aria-label="[^"]+"/);
  }
  // The phone menu repeats every header link.
  const header = html.slice(html.indexOf('<header class="site-header"'), html.indexOf('</header>'));
  const menu = header.slice(header.indexOf('nav-menu-panel'));
  for (const href of ['#product', '#download']) {
    assert.ok(menu.includes(`href="${href}"`), href);
  }
});

test('retains historical demo assets without rendering them as repeated sections', () => {
  const html = renderLandingPage();
  assert.equal((html.match(/data-film-open/g) ?? []).length, 1);
  assert.equal((html.match(/data-loop/g) ?? []).length, 2);
  assert.doesNotMatch(html, /data-chapter-media|media\/features\/(?:work|review|states|permission|model|worktree)\.mp4/);
  assert.ok(existsSync(new URL('media/stills/permission-1440.jpg', PUBLIC_DIR)), 'README media remains available');
});

test('compact layout is responsive and setup is grouped by platform', () => {
  const html = renderLandingPage();
  assert.equal((html.match(/class="companion-platform"/g) ?? []).length, 3);
  assert.match(html, /<details class="companion-pairing"/);
  assert.match(STYLES, /\.feature-grid\s*\{[\s\S]*?grid-template-columns: repeat\(auto-fit,/);
});
