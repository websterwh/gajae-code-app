# Remote agent-desktop companion

The companion lets a Gajae server use the existing reviewed `computer` tool on a paired laptop. It opens one authenticated outbound WebSocket to the server. It never opens a listener, mounts a display socket, or provides a general MCP, clipboard, browser, or remote-desktop proxy.

The one exception is deliberate and opt-in: `--shell` (see below) additionally exposes a small, bounded shell/file tool set for the machine the companion runs on. A companion started without that flag refuses every shell and filesystem request, whatever the server asks for.

## Update the companion

Stop any running companion process, then run its existing executable with
`--update` (or `-u`). `--version` displays the installed version.

```sh
./gajae-agent-desktop-companion-darwin-x64 --update
```

The updater selects the latest stable companion-tagged GitHub release for the
repository that built it (not the latest application release), downloads the
matching bare executable, verifies its published SHA-256, and replaces the
executable in place. It refuses downgrades. It does not change the stored device
credential, server configuration, or installed/bundled agent-desktop driver.
Normal connection startup also checks for updates automatically and restarts
into the new binary before connecting, so it never interrupts active desktop
work. Network failures or a 10-second update timeout do not block connecting.
Use `--no-auto-update` to skip this behavior. The standalone CLI is supported;
signed macOS application bundles must be updated as a whole.

Restart the companion normally after a manual update. If macOS requests accessibility
or screen recording permissions again, grant them to the updated binary.
Older binaries without this flag need a one-time manual download.

## Pair and run

1. In **Settings → Automation → Computer use**, keep the master switch off until native application automation is intended. Create a pairing code under **Remote devices**.
2. Get [`agent-desktop`](https://github.com/vercel-labs/agent-desktop).
   - **Bundled archive (recommended):** `gajae-agent-desktop-companion-<platform>.tar.gz` from the same GitHub release contains the companion *and* the matching `agent-desktop` (plus its helper, on macOS). Extracting it is the whole install: the companion prefers an `agent-desktop` sitting next to its own executable, so no `--install-agent-desktop`, Node, npm, brew, or `PATH` change is needed.
   - **Bare binary:** `gajae-agent-desktop-companion-<platform>` is still published for scripts that only want the companion. On its own it is a thin WebSocket client that spawns `agent-desktop mcp` as a subprocess and otherwise does nothing, so it needs one of the three installs below.
   - `./gajae-agent-desktop-companion --install-agent-desktop` - downloads the matching release tarball directly from `vercel-labs/agent-desktop`'s GitHub Releases, verifies its published sha256, and installs it under this OS's config directory. No Node/npm required. Once installed, every other companion command picks it up automatically with no `--executable` flag or `PATH` change needed.
   - `npm install -g agent-desktop` (requires Node).
   - `brew install vercel-labs/tap/agent-desktop` (macOS).

   To remove it again: delete whatever the chosen method installed (for `--install-agent-desktop`, that is the `agent-desktop` subfolder next to the companion's stored credential - see `--state` below for the parent directory; for npm/brew, use that tool's own uninstall). Then run the companion with the generated pairing command.

```sh
./gajae-agent-desktop-companion --server=gajae.example --pair=PAIRING_TOKEN
```

A pairing token is a convenience, not a requirement: running with only `--server` (no `--pair`) also registers a brand-new device - it still starts out needing approval exactly like a token pairing does, so skipping the token only skips copying it out of Settings first, it never skips the Trust step below.

```sh
./gajae-agent-desktop-companion --server=gajae.example
```

`--server` accepts a bare domain; `wss://` and the `/remote` path are filled in automatically. Pass a full URL instead (e.g. with a non-default port or path, or explicit `ws://` for local development) and it is used as given. Pass `--executable=/path/to/agent-desktop` if the `agent-desktop` CLI is not on `PATH`.

The companion stores its device credential under its OS config directory (`device.json`, mode `0600` on Unix). A pairing token's approval is implicit: it had to be copied out of this server's own Settings page, so a token-paired device is trusted and ready to use immediately. A device registered with only `--server` (no `--pair`) has proven nothing, so it shows up in Settings as "Needs approval" instead - click **Trust** before it can run anything. In that pending state the companion authenticates and reconnects fine (the terminal prints `Connected but not yet approved - check the web UI's Settings > Automation > Remote devices page and Trust this device.`) but never even starts `agent-desktop` or triggers an OS permission prompt - that only happens once this device is actually approved. **Untrust** pauses a device without deleting it (toggle **Trust** again to resume); **Remove** deletes the device outright and disconnects any live companion session using its credential - the companion is not blocked from reconnecting afterward either way: run it again and it registers as a new device needing approval again, the same as a first-time pairing. A `--pair=<token>` is retried on every connection attempt, even one with an existing stored credential, so passing a fresh token after a device was removed or untrusted for too long always works, not just on the very first run.

Run `./gajae-agent-desktop-companion --grant-permissions` once per machine (or any time later if a tool call fails on a permission error) to check the OS's current accessibility/screen-recording state and, if anything is missing, actually request it - calling `agent-desktop`'s own `permissions --request` (plus `--guide`, which opens System Settings with an on-screen walkthrough, on macOS). It does not need `--server` or `--pair`. On the normal `--server` connect path, the same check runs automatically exactly once, right after this device is approved - never before, and never for a device that is not yet trusted.

Expect `automation: unknown` (the System Events permission, used for macOS automation of other apps) to stay `unknown` after `--grant-permissions` even once Accessibility and Screen Recording show `granted` - this is intentional, per agent-desktop's own macOS skill documentation: Automation is never pre-requestable, it only ever prompts macOS the first time a command that actually needs it runs, and `unknown` is exactly its normal pending state until that first real use.

Run with `--help` to see every flag.

Production servers must expose `wss://` (TLS). Plain `ws://` is accepted only when the connection itself arrives over the loopback interface in a non-production process, which is a development client on the same machine; a `Host: localhost` header from anywhere else does not count. LAN, VPN, and reverse-tunnel deployments still require TLS and device credentials; network location is not authentication.

A reverse proxy (nginx, godoxy, Caddy, etc.) that terminates TLS and forwards plain HTTP to this server is a normal, secure setup, and needs no configuration: the proxy's `X-Forwarded-Proto: https` header is honored when the connection carrying it comes from loopback or a private address - which is what a proxy on this host or its container network is. The same header from a public address is ignored, because a client that reaches this process directly can write anything it likes, so nothing has to be switched on (or remembered) per deployment.

If the public hostname sits behind SSO/OIDC middleware (Pocket ID, Authelia, Authentik, etc.), exclude the `/remote` path from it. The companion authenticates with its own pairing token or device credential in the first protocol frame; it has no browser to complete a login redirect, so the middleware's rejection (401/403) looks identical to a misconfigured server and the companion now exits immediately instead of retrying forever. For godoxy specifically, add a path-scoped bypass, e.g. in the route's labels:

```yaml
proxy.gjc.middlewares.auth.exclude: /remote
```

(the exact label name depends on your godoxy OIDC middleware config - the requirement is only that `/remote` reaches the app without the SSO challenge).

The Settings download button's URL is baked into the Docker image at build
time, derived from the `APP_REPOSITORY` build argument used to build it (see
`docker/Dockerfile`), so each fork's image points at that fork's own GitHub
Releases automatically with no runtime configuration. Override it only if
needed by setting `GAJAE_COMPANION_DOWNLOAD_TEMPLATE` on the server to a URL
template containing a `{platform}` placeholder, for example
`https://github.com/OWNER/REPO/releases/latest/download/gajae-agent-desktop-companion-{platform}`.
The button is hidden only if neither the baked-in default nor an override
resolves to a valid template.

## Local shell and files (`--shell`)

Passing `--shell` lets the paired app work on the machine that runs the companion the way the GJC CLI would there: the same `computer` tool then also accepts `local_exec` (a shell command, with optional `cwd` and `timeout_ms`), `local_read_file`, `local_write_file`, `local_list_files`, and `local_search`. This is for work that has to happen on your own machine - your repository, your shell, your files - rather than on the server.

```sh
./gajae-agent-desktop-companion --server=gajae.example --shell
```

- **Off unless named.** No other flag implies it, and the companion advertises these tools to the server only while it is running with it. Restarting without the flag removes them on the next call.
- **Two gates.** Settings' **Computer use** master switch still applies, and the server re-checks the companion's advertised tools on every dispatch - a stale capability is never honoured.
- **No per-application prompt.** A shell command is not scoped to a window, so there is no application grant to approve; the launch flag is the consent. Only enable it for a server you would trust with this machine.
- **Bounded, not sandboxed.** Commands are capped at 32 KiB and 10 minutes, writes at 1 MiB, reads at 8 MiB, search at 1 MiB per file, output at 100k characters, and directory walks at 12 levels / 20k entries. It is otherwise real access to your account - the same reach your own terminal has.

## Safety and incident response

The server remains the authority for the app-owned `computer` tool, application grants, session binding, and validation. The companion independently accepts only the reviewed `desktop_*` tools - plus the `local_*` tools when it was explicitly started with `--shell` - and rejects everything else, along with foreground delivery, desktop scope, unbound input, expired deadlines, duplicate IDs, and device mismatches.

A device is ready only while its authenticated companion is connected and reports compatible agent-desktop schema/version readiness. Ensure the `agent-desktop` CLI and its accessibility permissions (macOS: Accessibility + Screen Recording; Linux: a reachable Wayland/X11 session) are granted on the laptop. Disable, disconnect, or remove a device in Settings to stop calls; removal revokes its credential and terminates the connection. Rotate server TLS credentials and remove affected devices after suspected credential loss.

This is not remote desktop support. It provides only the agent-desktop capabilities exposed by the existing background-only reviewed action set; it cannot transfer files or record the screen beyond the `desktop_screenshot`/`desktop_trace_export` tools already in the reviewed set, and it cannot control browser backends directly.
