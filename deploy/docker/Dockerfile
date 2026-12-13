# syntax=docker/dockerfile:1
# Linux native modules must be built on Ubuntu Jammy / glibc 2.35.
FROM ubuntu:22.04 AS build-tools

# Retried: a runner that cannot reach the archive for one moment should not fail
# a release, and a stale index here turns the install into "no installation
# candidate" rather than a clear network error.
RUN for attempt in 1 2 3 4 5; do \
        apt-get -o Acquire::Retries=5 update && break; \
        echo "apt-get update failed on attempt ${attempt}"; sleep 5; \
    done && \
    apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    python3 \
    make \
    g++ \
    tar \
    gzip \
    unzip \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb

RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && \
    apt-get install -y --no-install-recommends nodejs && \
    rm -rf /var/lib/apt/lists/*

# Manual/standalone builds can still fetch a branch or exact commit. CI overrides
# this stage with a named context exported from its verified checkout.
FROM build-tools AS appsource
ARG APP_REPOSITORY=https://github.com/websterwh/gajae-code-app.git
ARG APP_REF=main
ARG APP_SOURCE_REFRESH=manual
WORKDIR /src
RUN git init && \
    git remote add origin "${APP_REPOSITORY}" && \
    git fetch --depth=1 origin "${APP_REF}" && \
    git checkout --detach FETCH_HEAD && \
    test -n "${APP_SOURCE_REFRESH}" && \
    git rev-parse HEAD > .gajae-build-revision && \
    rm -rf .git

# Both npm installs use the exact lockfile and lifecycle patch inputs. Separate
# development and production trees avoid leaking build-only packages at runtime.
FROM build-tools AS dependency-inputs
WORKDIR /src
COPY --from=appsource /src/package.json /src/package-lock.json /src/.npmrc ./
COPY --from=appsource /src/scripts/fix-node-pty.js /src/scripts/apply-sdk-lifecycle-patch.mjs /src/scripts/
COPY --from=appsource /src/shared/sdkLifecyclePolicy.json /src/shared/
COPY --from=appsource /src/patches/gjc-sdk-lifecycle/manifest.json /src/patches/gjc-sdk-lifecycle/
COPY --from=appsource /src/scripts/release/prime-ripgrep-cache.mjs /src/scripts/release/

FROM dependency-inputs AS build-deps
RUN --mount=type=secret,id=github_token \
    node scripts/release/prime-ripgrep-cache.mjs && \
    GITHUB_TOKEN="$(cat /run/secrets/github_token 2>/dev/null || true)" npm ci && \
    rm -rf /root/.npm /tmp/vscode-ripgrep-cache-*

FROM dependency-inputs AS runtime-deps
COPY --from=appsource /src/shared/productIdentity.js /src/shared/
COPY --from=appsource /src/server/gjc-runtime-manifest.json /src/server/
COPY --from=appsource /src/scripts/start-isolated-dev.mjs /src/scripts/
COPY --from=appsource /src/scripts/release/ /src/scripts/release/
RUN --mount=type=secret,id=github_token \
    node scripts/release/prime-ripgrep-cache.mjs && \
    GITHUB_TOKEN="$(cat /run/secrets/github_token 2>/dev/null || true)" \
      node scripts/release/build-server-bundle.js --prepare-dependencies /bundle-deps && \
    chmod -R u+rwX,go+rX,go-w /bundle-deps/node_modules && \
    rm -rf /root/.npm /tmp/vscode-ripgrep-cache-*

# The verified Bun executable is rebuilt only if its fetcher/pins change.
FROM build-tools AS bun-runtime
WORKDIR /src
COPY --from=appsource /src/scripts/fetch-bun.mjs /src/scripts/
COPY --from=appsource /src/scripts/desktop-runtime/keys/oven-sh-bun-release-key.asc /src/scripts/desktop-runtime/keys/oven-sh-bun-release-key.asc
RUN node scripts/fetch-bun.mjs

# Cargo downloads persist in an ordinary layer across GitHub-hosted runners.
FROM build-tools AS rust-deps
WORKDIR /src
COPY --from=appsource /src/rust-toolchain.toml ./
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none
ENV PATH="/root/.cargo/bin:${PATH}"
COPY --from=appsource /src/native/gajae-core/Cargo.toml /src/native/gajae-core/Cargo.lock /src/native/gajae-core/
RUN mkdir -p native/gajae-core/src && \
    touch native/gajae-core/src/lib.rs native/gajae-core/src/main.rs && \
    cargo fetch --locked --manifest-path native/gajae-core/Cargo.toml

FROM rust-deps AS rust-core
COPY --from=appsource /src/native/gajae-core/src/ /src/native/gajae-core/src/
COPY --from=appsource /src/scripts/build-rust-core.mjs /src/scripts/
RUN node scripts/build-rust-core.mjs --release

FROM build-deps AS app-build
# Exclude only non-app trees and the commit stamp; copy shipped documentation
# separately below. The stamp must not invalidate compilation or bundle checks.
COPY --from=appsource --exclude=.gajae-build-revision --exclude=.github --exclude=website --exclude=docs --exclude=README.md /src/ /src/
COPY --from=bun-runtime /src/dist-native/bun /src/dist-native/bun
# Keep client/server ordering; independent native and dependency stages run concurrently.
RUN npm run build:client && npm run build:server
# These are the two documentation files required by SERVER_BUNDLE_INPUTS.
COPY --from=appsource /src/docs/SELF-HOST.md /src/docs/INSTALL.md /src/docs/
COPY --from=rust-core /src/dist-native/gajae-core /src/dist-native/gajae-core
# Keep the production tree read-only and out of the application layer. Existing
# native/SDK smoke checks still execute on a standalone copy.
RUN --mount=type=bind,from=runtime-deps,source=/bundle-deps/node_modules,target=/opt/gajae-app/node_modules \
    node scripts/release/build-server-bundle.js --directory /opt/gajae-app
# A bind mount must never leave an empty directory that shadows the final symlink.
RUN if [ -d /opt/gajae-app/node_modules ]; then rmdir /opt/gajae-app/node_modules; fi && \
    chmod -R u+rwX,go+rX,go-w /opt/gajae-app
COPY --from=appsource /src/.gajae-build-revision /src/.gajae-build-revision
ARG APP_REPOSITORY=https://github.com/websterwh/gajae-code-app.git
ARG APP_REF=main
RUN APP_COMMIT="$(cat /src/.gajae-build-revision)" && \
    test -n "${APP_COMMIT}" && \
    if [ "${#APP_REF}" -eq 40 ]; then test "${APP_COMMIT}" = "${APP_REF}"; fi && \
    printf '%s\n' "${APP_COMMIT}" > /opt/gajae-app/.image_revision && \
    APP_REPOSITORY_WEB="${APP_REPOSITORY%.git}" && \
    printf '%s\n' "${APP_REPOSITORY_WEB}/releases/latest/download/gajae-agent-desktop-companion-{platform}" > /opt/gajae-app/.companion_download_template && \
    printf '%s\n' "${APP_REPOSITORY_WEB}" > /opt/gajae-app/.image_repository && \
    printf '%s\n' "${APP_REF}" > /opt/gajae-app/.image_ref

# Debian 13 (trixie) rather than bookworm: bookworm's package set is frozen at
# the 2023 release, so anything packaged afterwards (newer ffmpeg, the OpenSSH
# 10 line) is unreachable from apt there. Node publishes the same 22.x runtime
# on trixie, so the application layer copied in below is unchanged.
FROM node:22-trixie-slim

LABEL org.opencontainers.image.title="Gajae Code App" \
      org.opencontainers.image.description="Container image for Gajae Code App fork builds with SSH and package provisioning" \
      org.opencontainers.image.source="https://github.com/websterwh/gajae-code-app" \
      org.opencontainers.image.licenses="MIT"

# Packages outside trixie main live in contrib or backports. Enable those
# components so Settings -> Packages can find and install any of them through
# apt. Backports is NotAutomatic, so this does not silently replace stable
# packages with newer backported versions.
RUN printf '%s\n' \
    'Types: deb' \
    'URIs: http://deb.debian.org/debian' \
    'Suites: trixie trixie-updates' \
    'Components: contrib' \
    'Signed-By: /usr/share/keyrings/debian-archive-keyring.pgp' \
    '' \
    'Types: deb' \
    'URIs: http://deb.debian.org/debian' \
    'Suites: trixie-backports' \
    'Components: main contrib' \
    'Signed-By: /usr/share/keyrings/debian-archive-keyring.pgp' \
    > /etc/apt/sources.list.d/trixie-backports.sources

# Install system dependencies:
# - build / archive tools & utilities
# - openssh-server for container SSH access
# - openssh-client for host control's outbound SSH (the daemon package does not
#   provide the `ssh` binary on a slim base image)
# - Playwright / Chromium headless rendering dependencies
# Debian 13 renamed the ATK, cups and alsa libraries for the 64-bit time_t
# transition; only the t64 names are published.
RUN apt-get update && apt-get install -y --no-install-recommends \
    apt-utils \
    ca-certificates \
    curl \
    git \
    nano \
    vim-tiny \
    busybox \
    python3 \
    python3-pip \
    procps \
    tini \
    util-linux \
    tar \
    gzip \
    unzip \
    jq \
    ffmpeg \
    openssh-server \
    openssh-client \
    chromium \
    chromium-sandbox \
    libnss3 \
    libatk1.0-0t64 \
    libatk-bridge2.0-0t64 \
    libcups2t64 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libpango-1.0-0 \
    libcairo2 \
    libasound2t64 \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb

# Set default editor alternative to nano
RUN update-alternatives --set editor /bin/nano 2>/dev/null || true
# Install uv & uvx (fast Python package / tool runner)
RUN curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh && \
    chmod 0755 /usr/local/bin/uv /usr/local/bin/uvx 2>/dev/null || true

# Install aqua (CLI package manager for GitHub releases) directly from GitHub release
RUN curl -sSfL https://github.com/aquaproj/aqua/releases/download/v2.66.0/aqua_linux_amd64.tar.gz | tar -xz -C /usr/local/bin aqua && \
    chmod 0755 /usr/local/bin/aqua

# Configure Git system-wide to trust all mounted directories.
RUN git config --system --add safe.directory '*'
WORKDIR /opt/gajae-app

# Copy package installation helper.
COPY scripts/install-github-app.py /usr/local/bin/install-github-app
RUN chmod +x /usr/local/bin/install-github-app

# Copy the application built from the selected fork revision. The companion
# download template is derived at build time from APP_REPOSITORY, so every
# fork's image points at its own GitHub Releases without manual configuration.
# Dependencies first, code second. Docker keeps each COPY as its own layer, so a
# redeploy after a code change transfers the small code layer and reuses the
# dependency layer, instead of pulling the whole ~700 MB tree every time.
# Put the dependency layer at its canonical runtime path. The SDK patch
# verifier deliberately rejects symlinked ancestors. COPY --link still keeps
# the production modules independent from the application code layer.
COPY --link --from=runtime-deps /bundle-deps/node_modules /opt/gajae-app/node_modules
COPY --link --from=app-build /opt/gajae-app /opt/gajae-app
# Preserve the old internal path for any custom scripts referring to it.
RUN mkdir -p /opt/gajae-deps && ln -s /opt/gajae-app/node_modules /opt/gajae-deps/node_modules

# Install global CLI wrapper for convenience.
RUN printf '#!/bin/sh\nexec node /opt/gajae-app/dist-server/server/cli.js "$@"\n' > /usr/local/bin/gajae-app && \
    chmod 0755 /usr/local/bin/gajae-app

# Create default mount points for persistent state.
RUN mkdir -p /data /data/bin /workspace /root/.gjc /var/run/sshd && \
    groupadd --gid 10001 gajae-browser && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin gajae-browser
# Default environment configuration
ENV GJC_WEB_CHROMIUM=1 GJC_CHROMIUM_UID=10001 GJC_CHROMIUM_GID=10001
ENV GJC_SHELL_BIN_DIR=/data/shell/bin
ENV PATH="/data/shell/bin:/data/npm-global/bin:/data/bin:/root/.local/share/aquaproj-aqua/bin:/usr/local/bin:$PATH" \
    EDITOR="nano" \
    VISUAL="nano" \
    UV_CACHE_DIR="/data/cache/uv" \
    PIP_CACHE_DIR="/data/cache/pip" \
    UV_LINK_MODE="copy" \
    AQUA_ROOT_DIR="/data/aqua" \
    AQUA_CONFIG="/data/aqua/aqua.yaml" \
    NPM_CONFIG_CACHE="/data/cache/npm" \
    NPM_CONFIG_PREFIX="/data/npm-global" \
    HOST=0.0.0.0 \
    SERVER_PORT=3001 \
    ALLOWED_HOSTS=* \
    DATABASE_PATH=/data/auth.db \
    WORKSPACES_ROOT=/workspace \
    GJC_WORKER_AGENT_DIR=/root/.gjc/agent \
    NODE_ENV=production \
    AUTO_UPDATE=true \
    POST_COMMANDS="" \
    GAJAE_COMPANION_DOWNLOAD_TEMPLATE="" \
    INSTALL_GJC_CLI=true \
    SSH_ENABLE=false \
    SSH_PORT=2222 \
    SSH_ALLOW_PASSWORD=false \
    SSH_PASSWORD="" \
    SSH_PUBLIC_KEYS="" \
    SSH_NO_AUTH=false \
    SSH_DEFAULT_COMMAND=""
EXPOSE 3001 2222

VOLUME ["/data", "/workspace", "/root/.gjc"]

COPY mempalace-autosave.ts /usr/local/share/gajae-app/mempalace-autosave.ts

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

## Reap orphaned worker descendants after process-group termination. A zombie
## in the old group prevents the supervisor from proving cleanup and restarting.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["start"]
