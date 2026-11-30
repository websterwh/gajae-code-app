import {
  DOCKER_IMAGE_URL,
  DOCKER_DOCS_URL,
  COMPANION_DOCS_URL,
  GAJAE_CODE_URL,
  ISSUES_URL,
  LICENSE_URL,
  PRODUCT_NAME,
  RELEASE,
  RELEASES_URL,
  REPOSITORY_URL,
  buildDownloads,
} from './releases.js';

/** Version of the historical footage, not the current Docker build. */
export const RECORDED_VERSION = '2.0.0-beta.20';

/** Media files, per the media contract. Paths are relative to website/public. */
export const MEDIA = {
  hero: {
    mp4: 'media/hero/hero-loop.mp4',
    webm: 'media/hero/hero-loop.webm',
    poster: 'media/hero/hero-poster.webp',
    width: 1920,
    height: 1200,
  },
  film: {
    mp4: 'media/film/gajae-code-app-film.mp4',
    poster: 'media/film/film-poster.webp',
    posterJpg: 'media/film/film-poster.jpg',
    width: 1920,
    height: 1080,
  },
};

function feature(id, width = 1600, height = 1000) {
  return {
    mp4: `media/features/${id}.mp4`,
    poster: `media/features/${id}-poster.webp`,
    width,
    height,
  };
}

const icons = {
  apple: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true"><path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>`,
  play: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.6-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z"/></svg>`,
  pause: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>`,
  arrow: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  external: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>`,
  down: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" aria-hidden="true"><path d="M12 4v12M6 11l6 6 6-6M5 20h14"/></svg>`,
  copy: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>`,
  menu: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="18" height="18" aria-hidden="true"><path d="M4 8h16M4 16h16"/></svg>`,
  close: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  github: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" width="16" height="16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`,
  shield: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3z"/><path d="m9 12 2 2 4-4"/></svg>`,
  scale: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true"><path d="M12 4v16M7 20h10M5 8h14M5 8l-2.5 6a3 3 0 0 0 5 0L5 8zM19 8l-2.5 6a3 3 0 0 0 5 0L19 8z"/></svg>`,
  laptop: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/></svg>`,
  spinner: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" width="14" height="14" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.22-8.56"/></svg>`,
  circleAlert: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>`,
  triangleAlert: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/></svg>`,
  cube: `<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/></svg>`,
};

function asset(path) {
  return `./${path}`;
}

function formatTimestamp(seconds) {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Pause/play for one loop. `name` tells the loops apart in a screen reader's control list. */
function mediaToggle(name, className = 'media-toggle') {
  return `<button class="${className}" type="button" data-media-toggle data-media-name="${name}" hidden aria-label="Pause ${name}">
            <span class="media-toggle-pause">${icons.pause}</span>
            <span class="media-toggle-play">${icons.play}</span>
          </button>`;
}

/**
 * A muted, looping clip. Posters above the fold load eagerly (`poster`). Posters further down
 * are lazy: main.js copies `data-poster` into `poster` as the clip nears the viewport, and a
 * <noscript> image stands in for it when scripts are off.
 */
function loopVideo(media, { label, className = 'loop-video', lazyPoster = true }) {
  const sources = [
    media.webm ? `<source src="${asset(media.webm)}" type="video/webm; codecs=av01.0.09M.08" />` : '',
    `<source src="${asset(media.mp4)}" type="video/mp4" />`,
  ].join('');
  const poster = lazyPoster ? `data-poster="${asset(media.poster)}"` : `poster="${asset(media.poster)}"`;
  const video = `<video class="${className}" muted playsinline loop preload="none" ${poster} width="${media.width}" height="${media.height}" aria-label="${label}" data-loop>${sources}</video>`;
  if (!lazyPoster) {
    return video;
  }
  return `${video}<noscript><img class="loop-fallback" src="${asset(media.poster)}" alt="" width="${media.width}" height="${media.height}" loading="lazy" decoding="async" /></noscript>`;
}

function faqItem(question, answer) {
  return `
          <details class="faq">
            <summary><span>${question}</span><span class="faq-mark" aria-hidden="true"></span></summary>
            <div class="faq-answer"><p>${answer}</p></div>
          </details>`;
}

function filmChapterList(filmChapters) {
  if (!filmChapters.length) {
    return '';
  }
  return `
          <ol class="film-chapters" aria-label="Film chapters">${filmChapters
            .map(
              (chapter) => `
            <li><button type="button" data-film-seek="${chapter.t}"><span class="film-chapter-time">${formatTimestamp(chapter.t)}</span><span>${chapter.title}</span></button></li>`,
            )
            .join('')}
          </ol>`;
}

export function renderLandingPage({ release = RELEASE, filmChapters = [] } = {}) {
  const downloads = buildDownloads(release);


  return `
    <a class="skip-link" href="#main">Skip to content</a>
    <header class="site-header" data-header>
      <div class="container header-inner">
        <a class="brand" href="#top" aria-label="${PRODUCT_NAME}, back to top">
          <img src="./brand/mark.svg" alt="" width="28" height="28" />
          <span>${PRODUCT_NAME}</span>
        </a>
        <nav class="nav" aria-label="Primary">
          <a class="nav-wide" href="#product">Product</a>
          <a class="nav-wide" href="#download">Companion</a>
          <a href="${DOCKER_DOCS_URL}">Docs</a>
          <a href="${RELEASES_URL}">Releases</a>
          <a href="${REPOSITORY_URL}">GitHub</a>
        </nav>
        <div class="header-actions">
          <a class="button button-small" href="#self-host">Get started</a>
          <details class="nav-menu" data-nav-menu>
            <summary aria-label="Menu">${icons.menu}</summary>
            <nav class="nav-menu-panel" aria-label="Menu">
              <a href="#product">Product</a>
              <a href="#download">Companion</a>
              <a href="${DOCKER_DOCS_URL}">Docs</a>
              <a href="${RELEASES_URL}">Releases</a>
              <a href="${REPOSITORY_URL}">GitHub</a>
            </nav>
          </details>
        </div>
      </div>
    </header>

    <main id="main">
      <section class="hero" id="top" aria-labelledby="hero-title">
        <div class="hero-glow" aria-hidden="true"></div>
        <div class="container hero-inner">
          <a class="release-pill" href="${DOCKER_IMAGE_URL}">
            <span class="live-dot" aria-hidden="true"></span>
            <span>Self-hosted · Docker · main</span>
          </a>
          <h1 id="hero-title">Run the agent.<br /><span class="h1-second">Watch the work.</span></h1>
          <div class="hero-row">
            <div class="hero-copy">
              <p class="lede">
                A self-hosted coding workspace powered by Gajae Code. Run coding agents on your Docker host and follow their work from any browser.
              </p>
              <div class="hero-links">
                <a class="quiet-link" href="${GAJAE_CODE_URL}">About Gajae Code</a>
                <a class="quiet-link" href="${REPOSITORY_URL}">Source code</a>
                <a class="quiet-link" href="#download">Remote companion</a>
              </div>
            </div>
            <div class="hero-actions">
              <div class="cta-row">
                <a class="button button-primary" href="#self-host">
                  ${icons.cube}
                  <span>Deploy with Docker</span>
                </a>
                <a class="button button-ghost" href="${asset(MEDIA.film.mp4)}" data-film-open aria-haspopup="dialog">
                  ${icons.play}
                  <span>Watch demo</span>
                </a>
              </div>
              <p class="platform-note"><span>Docker</span> · <span>Responsive web UI</span> · <span>Remote companion</span></p>
            </div>
          </div>
        </div>
        <div class="container hero-stage">
          <figure class="window" data-reveal>
            <div class="window-media">
              ${loopVideo(MEDIA.hero, {
                label:
                  'Gajae Code App running a real Gajae Code turn: a prompt is sent, the work block fills, a bash command waits on a permission card, Allow is clicked and the tests pass.',
                className: 'hero-video',
                lazyPoster: false,
              })}
            </div>
            ${mediaToggle('the hero clip')}
            <figcaption class="window-caption">
              <span class="caption-dot" aria-hidden="true"></span>
              <span>Earlier UI demonstration recorded in v${RECORDED_VERSION}. The current web interface may differ.</span>
            </figcaption>
          </figure>
          <figure class="hero-phone">
            <div class="phone-frame">
              ${loopVideo(feature('phone', 780, 1688), {
                label:
                  'The web UI at phone width on a real session: Allow is tapped on a Permission required card, the tests run and the turn finishes.',
                className: 'hero-video hero-phone-video',
              })}
            </div>
            <div class="hero-phone-foot">
              <figcaption>
                <span class="caption-dot" aria-hidden="true"></span>
                <span>Earlier web UI at phone width, recorded in v${RECORDED_VERSION}.</span>
              </figcaption>
              ${mediaToggle('the phone clip', 'media-toggle media-toggle-inline')}
            </div>
          </figure>
        </div>
      </section>

      <div class="get" id="get">
        <div class="container">
          <header class="section-head section-head-center" data-reveal>
            <p class="eyebrow eyebrow-plain">Run it yourself</p>
            <h2>Get started with Docker.</h2>
            <p class="section-lede">The web app runs on your server. The optional companion runs on a computer you want the agent to use.</p>
          </header>
          <div class="get-grid">
            <section class="self-host-card" id="self-host" aria-labelledby="self-host-title" data-reveal>
              <p class="eyebrow">Required · Server</p>
              <h3 id="self-host-title">Deploy the web app.</h3>
              <p>The container includes the server and agent runtime. Your data stays on persistent volumes.</p>
              <div class="host-row">
                <div><h4>Container image</h4><p><code>ghcr.io/websterwh/gajae-app-docker:latest</code></p></div>
                <div class="host-actions"><a class="button button-primary" href="${DOCKER_IMAGE_URL}">${icons.cube}<span>Container image</span></a></div>
              </div>
              <div class="code-block">
                <div class="code-head"><span>Docker Compose quick start</span><button class="copy-button" type="button" data-copy hidden>${icons.copy}<span>Copy</span></button></div>
                <pre tabindex="0" aria-label="Docker Compose commands"><code>git clone https://github.com/websterwh/gajae-code-app.git
cd gajae-code-app/deploy/docker
cp .env.example .env
# Set API_KEY in .env (generate with openssl rand -hex 32)
docker compose pull
docker compose up -d --no-build</code></pre>
              </div>
              <p>Open <code>http://localhost:3001</code> on the host. Configure authentication and HTTPS before exposing the service remotely.</p>
              <div class="host-row">
                <div><h4>Persistent data</h4><p>/data · /workspace · /root/.gjc</p></div>
              </div>
              <p class="host-foot"><a class="quiet-link" href="${DOCKER_DOCS_URL}">Full Docker setup and environment variables</a></p>
            </section>
            <section class="download-card" id="download" aria-labelledby="download-title" data-reveal>
              <div class="download-card-top">
                <img class="download-icon" src="./brand/mark.svg" alt="" width="56" height="56" />
                <div>
                  <p class="eyebrow">Optional · Remote device</p>
                  <h3 id="download-title">Agent-desktop companion</h3>
                  <p class="download-meta">v${release.version} · ${release.publishedLabel}</p>
                </div>
              </div>
              <p class="availability">Connect a computer to your existing Gajae server for approved native application automation. No companion is needed for ordinary browser-based coding sessions.</p>
              <div class="companion-platforms">
                ${['macOS', 'Linux', 'Windows'].map((platform) => `
                <div class="companion-platform"><h4>${platform}</h4><div class="platform-links">
                  ${downloads.archives.filter((archive) => archive.platform === platform).map(({ architecture, href }) => `<a class="button button-secondary button-small" href="${href}" aria-label="Download companion for ${platform} ${architecture}">${architecture}</a>`).join('')}
                </div></div>`).join('')}
              </div>
              <div class="download-actions">
                <a class="button button-secondary" href="${downloads.tagUrl}">Release details</a>
                <a class="checksum-link" href="${downloads.checksumHref}" aria-label="SHA-256 checksums for companion archives">SHA256SUMS</a>
              </div>
              <details class="companion-pairing" id="companion-setup">
                <summary>How to pair a device</summary>
                <p>Verify and extract the archive. In Settings → Automation → Remote devices, create a pairing code and run the generated command on the target computer. Approve the device if required, grant OS permissions and enable computer use. Remote connections require TLS.</p>
                <a class="quiet-link" href="${COMPANION_DOCS_URL}">Full pairing guide</a>
              </details>
            </section>
          </div>
        </div>
      </div>

      <section class="capabilities compact-features" id="product" aria-labelledby="product-title">
        <div class="container">
          <header class="section-head" data-reveal>
            <p class="eyebrow">Features</p>
            <h2 id="product-title">Your coding workbench.</h2>
          </header>
          <div class="feature-grid">
            <article class="tile" data-reveal>
              <p class="eyebrow">01 · Sessions</p>
              <h3>Live agent conversations</h3>
              <p>Switch models, track reasoning and tools in real time, review inline diffs, stop or steer active turns, and isolate projects in Git worktrees. Search, export and archive sessions; use scoped Git actions.</p>
            </article>
            <article class="tile" data-reveal>
              <p class="eyebrow">02 · Tooling</p>
              <h3>Manage your environment</h3>
              <p>Install and update APT, Python, NPM, GitHub-release and Android SDK packages. Manage skills and MCP servers with version pinning and project scopes. Optional SSH gives you direct Gajae CLI access.</p>
            </article>
            <article class="tile" data-reveal>
              <p class="eyebrow">03 · Automation</p>
              <h3>Connect your devices</h3>
              <p>Use the companion for approved remote computer use, with separately enabled shell/file access. Optional host control supports scoped SSH and per-call approval; browser automation uses configured Aside and Ego backends.</p>
            </article>
            <article class="tile" data-reveal>
              <p class="eyebrow">04 · Access</p>
              <h3>Control access and permissions</h3>
              <p>API keys, local sign-in or OIDC. Choose per-project Ask, Auto-approve edits or Bypass (default). Restrict remote access to trusted users and use HTTPS.</p>
            </article>
            <article class="tile" data-reveal>
              <p class="eyebrow">05 · Productivity</p>
              <h3>Chat, voice and memory</h3>
              <p>Quick chat, side chats, streaming voice transcription, prompt history, usage dashboards and optional MemPalace memory. Commands such as <code>/btw</code>, <code>/tree</code>, <code>/compact</code> and <code>/retry</code> keep work moving.</p>
            </article>
            <article class="tile" data-reveal>
              <p class="eyebrow">06 · Anywhere</p>
              <h3>Stay connected</h3>
              <p>Follow the same sessions and approve tools from a phone or computer. Get web push over HTTPS, notification sounds or Telegram delivery. Ten UI languages.</p>
            </article>
          </div>
        </div>
      </section>

      <section class="faq-section" id="faq" aria-labelledby="faq-title">
        <div class="container faq-inner">
          <header class="faq-head"><h2 id="faq-title">FAQ</h2></header>
          <div class="faq-list">
            ${faqItem('Is it free?', 'Yes. MIT-licensed; model subscriptions or usage costs are separate.')}
            ${faqItem('Where does my data go?', 'Project files and execution state stay on your server. Prompts and context go to the model provider you select.')}
            ${faqItem('How can I access it remotely?', 'Use a trusted network path such as a VPN or tailnet, or an authenticated HTTPS reverse proxy. See the <a href="' + DOCKER_DOCS_URL + '">Docker guide</a>.')}
          </div>
        </div>
      </section>
    </main>

    <footer class="site-footer">
      <div class="container footer-inner">
        <div class="footer-brand">
          <img class="footer-wordmark" src="./brand/wordmark-pixel-on-dark.webp" alt="Gajae Code" width="1422" height="313" loading="lazy" decoding="async" />
          <p>${PRODUCT_NAME} · Self-hosted · MIT License</p>
        </div>
        <nav class="footer-links" aria-label="Footer">
          <a href="${GAJAE_CODE_URL}">Gajae Code</a>
          <a href="${DOCKER_DOCS_URL}">Docker guide</a>
          <a href="${RELEASES_URL}">Releases</a>
          <a href="${LICENSE_URL}">License</a>
          <a href="${ISSUES_URL}">Issues</a>
          <a href="${REPOSITORY_URL}">GitHub</a>
        </nav>
      </div>
    </footer>

    <dialog class="film-dialog" id="film-dialog" aria-labelledby="film-dialog-title">
      <div class="film-dialog-inner">
        <div class="film-dialog-head">
          <h2 id="film-dialog-title">${PRODUCT_NAME}, the film</h2>
          <button class="dialog-close" type="button" data-film-close aria-label="Close the film">${icons.close}</button>
        </div>
        <div class="film-player">
          <video class="film-video" controls muted playsinline preload="none" data-poster="${asset(MEDIA.film.poster)}" width="${MEDIA.film.width}" height="${MEDIA.film.height}" data-film-src="${asset(MEDIA.film.mp4)}" aria-label="${PRODUCT_NAME} product film, silent, with on-screen captions"></video>
        </div>${filmChapterList(filmChapters)}
      </div>
    </dialog>
  `;
}
