# Gajae Code App Docker

Docker packaging for **Gajae Code App** (`gajae-app`), built from a revision of the [`websterwh/gajae-code-app`](https://github.com/websterwh/gajae-code-app) source fork. It includes universal package provisioning (APT/UV/Pip/NPM/Aqua), Android ADB auto-connect, and direct SSH CLI access.

This directory *is* the container project: it used to live in its own
`gajae-app-docker` repository, which meant a source change needed a push to two
repositories before an image existed. The packaging now ships with the app and
`.github/workflows/docker-publish.yml` in the app repository builds it. The
image name is unchanged (`ghcr.io/websterwh/gajae-app-docker`), so existing
compose files and pulls keep working.

---

## Highlights

- **Latest fork builds**: The image compiles the current source-fork `main` when rebuilt without Docker's cache; startup never rewrites application code.
- 🔀 **Upstream-friendly fork workflow**: Merge `devswha/gajae-code-app` into the source fork, then rebuild the image.
- 📦 **Universal Addon Package Provisioning**:
  - `APT_PACKAGES`: Comma-separated Debian packages (e.g. `openjdk-17-jre-headless,ffmpeg`).
  - `ANDROID_SDK_PACKAGES`: Android SDK components installed with Google's `sdkmanager` (e.g. `platform-tools,platforms;android-35`). No Debian package exists for the SDK, so this is the only route that keeps it on `/data`.
  - `UV_TOOLS`: Standalone Python CLI tools / MCP servers (e.g. `serena,canvas-mcp-server`).
  - `PIP_PACKAGES`: Global Python packages via `uv pip install --system --break-system-packages`.
  - `NPM_PACKAGES`: Global Node packages via `npm install -g` (installed under `/data/npm-global`).
  - `GITHUB_APPS`: GitHub release CLI binaries via Aqua (e.g. `skylot/jadx,iBotPeaches/Apktool`).
- ⚡ **Persistent Disk Caching**: APT archives, UV tools, Pip wheels, Aqua downloads, and NPM caches are rooted in `/data/cache/` for instant, cached boots.
- 💻 **Direct Container SSH Access**: In-container SSH daemon (`SSH_ENABLE=true`, port `2222`) that opens into the workspace root (`/workspace`) by default, and can drop you straight into an interactive `gjc` coding session. Supports keyless/passwordless (`SSH_NO_AUTH=true`), passwords, or SSH public keys.
- 🛡️ **Zero Host Docker Socket Dependency**: Never mounts `/var/run/docker.sock`.

---

## Quick Start

### 1. Using Docker Compose (Recommended)

1. Clone the app repository:
   ```bash
   git clone https://github.com/websterwh/gajae-code-app.git
   cd gajae-code-app/deploy/docker
   ```

2. Configure environment variables:
   ```bash
   cp .env.example .env
   # Set API_KEY (openssl rand -hex 32), or temporarily set
   # ALLOW_UNAUTHENTICATED_REMOTE=true for isolated first-run OIDC setup.
   # Edit .env to customize packages, SSH, or port mappings.
   ```

   The container must bind `0.0.0.0` to be port-mapped, so the port is reachable
   from wherever it is published. With neither `API_KEY` nor sign-in configured
   the server refuses to start unless `NO_AUTH=true` or the explicit
   `ALLOW_UNAUTHENTICATED_REMOTE=true` opt-out is set. The example `.env` binds
   published ports to `127.0.0.1` by default. Set `PUBLISH_ADDRESS` to a trusted
   LAN interface or `0.0.0.0` only after configuring access and firewall rules.
   Existing Compose configurations without this variable keep their old port
   bindings. For OIDC setup, use the temporary opt-out on an isolated binding,
   configure sign-in, then remove the opt-out and recreate the container.
   The Authentication settings' local-network allow-list is unchanged.

3. Build and start the container:
   ```bash
   docker compose up -d --build
   ```

4. Access the Web UI:
   Navigate to **`http://localhost:3001`** in your browser.
   When OIDC is required and the app session has expired, opening the homepage
   or a deep link goes directly to the provider. An active SSO session can
   return you to the requested page without a prompt. Open `/login` directly
   to use a configured local password. Signing out also lands on `/login`.

5. (Optional) Connect via SSH directly to GJC CLI:
   If `SSH_ENABLE=true` and `SSH_PORT=2222`:
   ```bash
   ssh -p 2222 root@localhost
   ```

---

## Updating the App Fork

The container never applies runtime patches. Application changes belong in
[`websterwh/gajae-code-app`](https://github.com/websterwh/gajae-code-app).
After cloning that fork, configure its upstream remote once:

```bash
git remote add upstream https://github.com/devswha/gajae-code-app.git
git fetch upstream
git merge upstream/main
git push origin main
```

The image follows the trigger branch automatically in CI. To rebuild locally
instead, run this from the repository root (the Dockerfile clones the app
source, so the build context is only the packaging directory):

```bash
docker build --build-arg APP_REF=main -t ghcr.io/websterwh/gajae-app-docker:latest deploy/docker
```

or, from `deploy/docker`, `docker compose build --pull --no-cache && docker compose up -d`.

`APP_REF` defaults to `main`. Override it with a commit only when a fixed
revision is required.

---

## Environment Variables Specification

### Core App & Network
| Variable | Default | Description |
|---|---|---|
| `HOST` | `0.0.0.0` | Bind address, and the only knob for it. `0.0.0.0` is required for container port mapping; `127.0.0.1` keeps the app unreachable from outside the container. A non-loopback bind with no `API_KEY` and no sign-in is refused at startup. |
| `SERVER_PORT` | `3001` | Published WebUI port. |
| `PUBLISH_ADDRESS` | `127.0.0.1` in example `.env`; `0.0.0.0` for existing configurations without it | Host interface for published WebUI and SSH ports. |
| `ALLOW_UNAUTHENTICATED_REMOTE` | `false` | Explicitly allow a non-loopback bind without configured sign-in or API key. Use only for isolated setup or intentional private-network access. |
| `GAJAE_SESSION_MAX_HOURS` | `168` | Absolute session lifetime in hours (1–8760), with 12-hour idle expiry. Logout revokes the session; identity policy or local password changes revoke existing sessions. Upgrading from legacy cookies requires signing in once. LAN access and NO_AUTH are unaffected. |
| `NO_AUTH` | `false` | Set to `true` to disable sign-in entirely as a break-glass. Saved OIDC settings are kept and apply again once it is unset. |
| `API_KEY` | *(empty)* | Shared key for non-desktop deployments. Required for a non-loopback bind unless OIDC sign-in is configured. Send it as `x-api-key`; per-user `ck_...` keys from Settings are also accepted. |
| `GAJAE_LOCAL_PASSWORD` | *(empty)* | Password for the sign-in page's username-and-password form, for a deployment that signs in with OIDC but also wants a local way in. Can also be set from Settings -> Authentication (stored hashed). With neither set, `API_KEY` and per-user `ck_...` keys are accepted as that password. |
| `GAJAE_LOCAL_USERNAME` | `owner` | Username that goes with `GAJAE_LOCAL_PASSWORD`. |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1` | Extra DNS names admitted by the host/origin check, comma separated. Literal IPs and localhost are always admitted; `*` disables the check. |
| `TRUSTED_PROXIES` | *(empty)* | Peers whose `X-Forwarded-For` and `X-Forwarded-Proto` are believed, comma separated IPs or CIDRs. Loopback is always trusted; another container or a proxy on another machine has to be listed, or the app judges the proxy's address instead of the browser's. Required for non-loopback TLS-terminating reverse proxies, including the companion. Configure proxies to overwrite untrusted forwarded headers. Never list a client subnet. The older name `GAJAE_TRUSTED_PROXIES` is still read. |
| `DATABASE_PATH` | `/data/auth.db` | Path to persistent SQLite database. |
| `WORKSPACES_ROOT` | `/workspace` | Default directory root for GJC agent projects. |
| `GJC_WORKER_AGENT_DIR` | `/root/.gjc/agent` | Storage directory for agent sessions and custom skills. |
| `APP_REPOSITORY` | `https://github.com/websterwh/gajae-code-app.git` | Source repository cloned during the image build. Set as a Compose build argument. |
| `APP_REF` | `main` | Fork revision built into the image. Use `main` for the latest fork code or a commit for a fixed revision. Set as a Compose build argument. |

### Universal Package Provisioning
| Variable | Default | Description |
|---|---|---|
| `APT_PACKAGES` | *(empty)* | Comma-separated Debian packages to install via APT (`openjdk-17-jre-headless,ffmpeg`). |
| `ANDROID_SDK_PACKAGES` | *(empty)* | Comma-separated Android SDK components installed through the `android` manager (`platform-tools,platforms;android-35,build-tools;35.0.0`). The first install fetches Google's command-line tools into `<config root>/android-sdk`; components and accepted licenses stay there, so a recreate does not download them again. Also selectable as `android` in Settings -> Packages, which is what keeps every component in the ledger. |
| `UV_TOOLS` | *(empty)* | Comma-separated isolated Python CLI tools / MCPs via `uv tool install` (`serena`). |
| `PIP_PACKAGES` | *(empty)* | Comma-separated Python packages installed globally via `uv pip install --system --break-system-packages`. |
| `NPM_PACKAGES` | *(empty)* | Comma-separated Node packages installed globally via `npm install -g` (`typescript,prettier`). Persisted under `/data/npm-global`. |
| `GITHUB_APPS` | *(empty)* | Comma-separated GitHub release apps installed via Aqua (`skylot/jadx,iBotPeaches/Apktool`). |
| `UV_TOOL_DIR` | `<config root>/app/uv` | Where `uv tool install` puts its environments. Defaults beside `GJC_WORKER_AGENT_DIR`, so it survives with the mounted config; overridable. |
| `UV_TOOL_BIN_DIR` | `<config root>/app/bin` | Where uv tool executables appear. Prepended to `PATH` for the app and for `gjc`'s child processes; overridable. |
| `AUTO_UPDATE` | `true` | Update installed packages, the standalone GJC CLI and the image check on boot. Packages pinned to a version are skipped. Set `false` to install missing pieces without replacing working ones. |
| `POST_COMMANDS` | *(empty)* | Custom shell commands executed after provisioning (e.g. `adb connect 192.0.2.79:5555`). |

Boolean variables take `true` or `false` (`1`/`0` is still accepted for older deployments).

MemPalace has no install/update environment variable. Install and enable it from
**Settings > Memory**; the app installs the binary, MCP entry and autosave hook,
and keeps them tied to the mounted config.

Provisioning keeps a per-package ledger at `<config root>/app/provision-ledger.json`
(`/root/.gjc/app/provision-ledger.json` with the compose file). A package is
recorded as installed only after the install and its verification both succeed;
a failed package is recorded as failed and retried on the next boot. With no
config volume mounted, the ledger and tool directories resolve inside the
container layer and are lost on recreate - the standard compose file mounts
`./gjc-config` at `/root/.gjc`, so nothing special is needed there.

### Packages in Settings

Settings -> **Packages** manages the same packages without editing compose, and
persists to `<config root>/app/packages.json` on the same mount, so a package
added there is still wanted after the container is recreated. On boot every
package named in `UV_TOOLS`, `PIP_PACKAGES`, `NPM_PACKAGES` or `GITHUB_APPS` is
copied into `packages.json` if it is not there yet. That makes the env lists
seeds: once Settings lists the packages, the variables can be deleted from
`.env` without losing anything, and a recreate on a host without them keeps
installing the same set.

Removing a package in Settings only deletes its entry from that file - nothing
is uninstalled, because the binaries are shared with whatever else on the
machine uses them. `APT_PACKAGES` is not part of this: apt installs stay
declared in the compose file.
### Direct SSH & GJC CLI Access
| Variable | Default | Description |
|---|---|---|
| `SSH_ENABLE` | `false` | Enable the in-container SSH daemon. |
| `SSH_PORT` | `2222` | Internal listening port for the container SSH daemon. |
| `SSH_ALLOW_PASSWORD`| `false` | Allow password authentication for SSH. |
| `SSH_PASSWORD` | *(empty)* | Root password for SSH if password authentication is enabled. |
| `SSH_PUBLIC_KEYS` | *(empty)* | Public key(s) or URL (https://...) to authorize for SSH. |
| `SSH_NO_AUTH` | `false` | Permit passwordless/keyless direct SSH login (for trusted private networks). |
| `SSH_DEFAULT_COMMAND`| *(empty)* | Optional command to run on SSH login (leave empty to land directly in standard bash shell). |
| `INSTALL_GJC_CLI` | `true` | Create standalone launcher at `/data/bin/gjc`. |

The image ships no syslog, so sshd writes its connection, authentication and
disconnect lines to `/data/logs/sshd.log` with `-E`. The file is truncated on
every boot and holds the connections made since that container start, which is
what to read when a login hangs. Optional package installs run in the
background at the lowest CPU and I/O priority, so they do not delay a login.

---

## Security Notes

- **A credential is required for a remote bind.** Set `API_KEY` or configure
  OIDC sign-in before publishing the port. `ALLOW_UNAUTHENTICATED_REMOTE=true`
  exists only for an operator who deliberately wants an open instance.
- **Host admission is closed by default.** Loopback and literal IP addresses are
  admitted on their own, so `http://<lan-ip>:3001` still works. Add reverse-proxy
  DNS names to `ALLOWED_HOSTS`; `*` turns the check off and restores the
  DNS-rebinding exposure it exists to prevent.
- **Secrets are stored in plain text, as the GJC client stores them.** `auth.db`
  holds provider tokens, GitHub tokens, API keys and the OIDC client secret;
  `voice-config.json` and everything under `gjc-config/` are secret material too.
  The entrypoint applies `umask 077` and the database is created `0600`, so other
  local users cannot read them. Treat backups of `./data` and `./gjc-config` as
  credentials and encrypt them (encrypted volume, `age`, `gpg`), and never commit
  `.env` or `data/`.
- **`POST_COMMANDS` is executed with `eval` on every boot.** Keep it out of
  shared compose files and treat it like any other root shell command.

---

## Storage & Volume Layout

| Container Path | Host Path (Compose) | Purpose |
|---|---|---|
| `/data` | `./data` | Persistent SQLite database (`auth.db`), logs, caches (`apt`, `uv`, `pip`, `aqua`, `npm`), host SSH keys, installed CLI binaries (`/data/bin`), and (via entrypoint-created symlinks) `~/.gajae-app` and `~/.claude` - chat transcripts and per-provider session state, which `auth.db` only indexes by path and does not itself contain. Also linked here so tool state outlives a recreate: `~/.config` (gh auth, pip and uv config), `~/.gitconfig`, `~/.ssh`, `~/.local` (`pip install --user`, pipx), `~/.cache`, `~/.bun`, and `~/.android` (adb's host key, so an authorised device stays authorised). An existing real directory at one of these paths is adopted onto the mount once, when the mount is still empty, and left alone otherwise; nothing is deleted before it has been copied. |
| `/workspace` | `./workspace` | Projects directory where the coding agent inspects and edits code. |
| `/root/.gjc` | `./gjc-config` | Agent configurations, credentials, custom skills, chat image assets (`/root/.gjc/assets`, which the entrypoint symlinks to `~/.gajae-app/assets`), and the Android SDK (`/root/.gjc/android-sdk`) that the `android` package manager installs into. |

---

## License

MIT

### Build cache and source selection

CI exports only tracked files from the triggering checkout as a named BuildKit context. It imports and exports a separate GHCR `buildcache` tag; `latest` remains the verified deployment image. Manual builds still fetch `APP_REPOSITORY` / `APP_REF`. For a moving branch, pass a new `APP_SOURCE_REFRESH` value (or use `--no-cache`) to refresh the manual source stage. Exact commit SHAs are recommended for reproducible builds. The Ubuntu 22.04 native build, SDK patch check, glibc audit and isolated native smoke remain mandatory.

The `Docker Build Benchmark` PR workflow compares an uncached build against a second build with only a harmless server source edit. It checks the image revision, SDK patch, Rust/Bun executables and HTTP health. The warm measurement reuses the same BuildKit runner, so it isolates layer invalidation rather than measuring GHCR cache transfer. Production runs measure cross-runner registry-cache behavior; no PR benchmark pushes a deployment image.

Production prepares the existing BuildKit registry cache in parallel with all CI verification lanes, using a cache-only output (no deployable image). The publication job depends on both jobs and requires successful verification, even when cache preparation fails; it can rebuild from scratch if the cache is unavailable. Only the gated publication job pushes `latest`. PR validation exercises the cache-only path with read-only permissions and no registry writes. CI partitions checks, native/build checks, and Node/Bun server and client tests onto isolated runners; the canonical local and SDK verification command is unchanged.

Application compilation ignores workflow files, the standalone website, unshipped documentation and the revision stamp. The two required bundled docs are copied before packaging; the exact revision is copied only after the verified app bundle is assembled. The benchmark verifies that a metadata-only change retains compilation and packaging cache hits while the stamped revision changes, and smoke-tests all three images. Buildx cleanup is disabled only on disposable GitHub-hosted runners. CI balances Bun files by measured wall time across two isolated shards per client/server lane and Node version, with unknown files assigned a default weight; no test timeouts or assertions are changed. This increases concurrent runner usage.

## Sandboxed Chromium with Docker run or MOS

The image launches Chromium as its dedicated `gajae-browser` user. The browser
sandbox stays enabled. Some Docker host policies still deny the namespace
operations it needs; an image update cannot change the host policy. A startup
error containing `Failed to move to new namespace` / `Operation not permitted`
can be checked without changing policy:

```bash
docker exec CONTAINER runuser -u gajae-browser -- unshare --user --map-root-user true
```

If the check is denied, review the host policy. One supported approach is the
[Playwright Docker seccomp profile](https://playwright.dev/docs/docker), which
extends Docker's syscall filter to allow `clone`, `setns`, and `unshare`. Download
the complete profile to a persistent **host** path, using this pinned revision:

```bash
curl --fail --location \
  https://raw.githubusercontent.com/microsoft/playwright/cfe490d941f992655948eee8fd4fd94e1c4234bf/utils/docker/seccomp_profile.json \
  --output /absolute/host/path/chromium-seccomp.json
```

After reviewing and approving that policy change, add this argument to the
existing Docker run configuration (MOS: the container's extra Docker arguments),
and recreate the container while retaining its existing mounts, environment,
ports and image:

```text
--security-opt seccomp=/absolute/host/path/chromium-seccomp.json
```

This path is read by Docker on the host; putting the file only in the container
does not configure it. The change permits those namespace operations throughout
this container, not just for Chromium. It retains Chromium's sandbox and the
profile's other restrictions. It does not override separate host kernel or
AppArmor restrictions; rerun the diagnostic and inspect startup logs if it
remains denied. Removing the argument and recreating rolls back the policy.

A separate browser service would offer a tighter permission boundary but is not
currently supported by this app's private Chromium pipe transport. Avoid using
privileged mode, `SYS_ADMIN`, an unconfined filter, or disabling Chromium's
sandbox as a routine workaround.

## Automatic tool updates

The supervised container checks installed, unpinned tools and the GJC CLI for
updates in the background and applies confirmed releases automatically. The web
UI shows a small progress popup; dismissing it does not cancel the update.
Pinned packages keep their configured versions. Failed installs remain visible
for an explicit retry rather than repeating continuously.

A CLI update can still require a server restart; the updater does not force
that restart during active work. Container image updates are managed by Docker
or MOS, separately from installed-tool updates.

### Interactive browser sizing and website compatibility

The built-in Chromium page follows the visible browser panel's width and height,
including sidebar resizing, expansion, and the typing drawer. Each conversation
keeps its own viewport. Large panels are capped at 4096 pixels per axis and
8 megapixels to bound screenshot work.

The interactive browser uses the installed Chromium version and native client
hints, with the headless user-agent marker and automation indicator suppressed
for ordinary website compatibility. Persistent profile cookies remain available.
This does not guarantee access to sites that reject shared/server IP addresses,
require CAPTCHA completion, or apply their own browser checks. No proxy or CAPTCHA
service is included.

### Review fixes and persistence

`AUTO_UPDATE=false` disables automatic package/CLI replacements both at boot and
while the server runs. The server owns automatic update attempts; browser clients
only observe progress and may explicitly retry failures. APT candidate ordering
comes from APT, Python package versions use PEP 440, and npm/GitHub releases use
SemVer. These changes do not update or patch the embedded GJC SDK.

Quota-reset scheduling uses the selected provider/model's original scoped quota
limits, before display pools are collapsed. It waits for every exhausted window
for that model to reset, then refreshes the same model's quota before sending.
Unknown or stale model quota never borrows another model's reset time.

On the first startup after the session-move repair, the app checks its managed
transcript stores for intact conversations missing from the index or pointing
to a removed transcript. It restores those rows without changing healthy rows
and records completion so later starts keep their incremental scan. If the old
app row was deleted, the recovered conversation uses the transcript's native ID.

ACP history is loaded on demand and persisted using asynchronous incremental
event journals. Existing snapshots remain readable and migrate on their next
save; a one-time `.json.legacy` copy preserves each original snapshot. Keep the
history directory together in backups. Older application versions cannot read
the new journal format without restoring the saved legacy snapshot (which does
not contain messages written after migration). Unreferenced UUID-named managed
ACP binary installations are cleaned while no installation is in flight.

Desktop tool catalogs are generated from `shared/desktopToolNames.json` with
`node scripts/generate-desktop-tools.mjs`; tests reject drift between the server,
worker and companion copies. Runtime authorization remains independent.
