# Gajae Desktop · Rust/Tauri remote-first client (early development)

This is a **new**, separate Tauri 2 native client that connects to the current Docker-hosted Gajae web UI. Its design is informed by the archived original `archive/standalone-builds` Tauri application without reviving the archived embedded Node server or outdated authentication model.

## Implemented in this slice

- Rust/Tauri shell around the **existing** remote Gajae web interface, using WebView2 on Windows, WebKitGTK on Linux, and WKWebView on macOS.
- Dedicated, persistent webview data profile (the OS webview retains session cookies across app restarts; server expiry still applies).
- Native macOS menu bar / Linux/Windows system tray with Open, Settings, Browser, Quit.
- An independent, **top-level** native browser view for sites including Amazon. This is a real browser view, *not* an iframe, pixel stream, or browser proxy. Integration as in-app tabs is a subsequent step.
- Native OS notifications subscribe to the existing signed-in `/desktop-notifications` WebSocket channel with a stable per-install endpoint; no separate polling service or web-page IPC. Includes a test action.
- Explicit local folder selection with persistent canonical folder grants, forwarded only to a strictly path-scoped companion mode. Arbitrary shell commands are not implied by folder selection.
- A native remote-control toggle that authorizes the device through the current Gajae OIDC session, without a pairing token or second Trust click; launches the existing Rust companion as a bundled sidecar. It automatically offers the checksum-verified agent-desktop driver installer on first enable; if driver installation fails, the UI reports that desktop automation is unavailable while folder tools remain usable. The server enrollment endpoint and companion folder enforcement must be deployed at matching versions before enabling it.
- The remote Gajae window and native browser windows are excluded from Tauri capability grants; only the local settings window can invoke native code.

## Developer build

From the repository root on macOS:

```sh
cargo test --manifest-path desktop-rs/src-tauri/Cargo.toml
cargo build --release --locked --manifest-path companion-rs/Cargo.toml
triple="$(rustc -vV | sed -n 's/^host: //p')"
mkdir -p desktop-rs/src-tauri/binaries
cp companion-rs/target/release/agent-desktop-companion "desktop-rs/src-tauri/binaries/agent-desktop-companion-${triple}"
cargo build --manifest-path desktop-rs/src-tauri/Cargo.toml
# Build a .app/.dmg after installing the Tauri CLI:
npm ci --prefix desktop-rs
cd desktop-rs && npm run build:macos
```

Build from `desktop-rs` so Tauri picks up the checked-in `src-tauri` configuration. The [Rust desktop clients workflow](../.github/workflows/rust-desktop-clients.yml) builds unsigned macOS DMGs for Apple Silicon and Intel, Linux x64 DEB, and Windows x64 NSIS installers for QA. Pull requests affecting the client and manual workflow runs provide temporary GitHub Actions artifacts; they never publish a GitHub Release. Windows needs MSVC and WebView2; Linux needs GTK3/WebKitGTK 4.1 and the tray/appindicator development packages. Cross-platform runtime validation requires native CI runners on each OS; macOS compilation does not establish Windows/Linux compatibility.

## Publishing unsigned desktop previews

After the desktop workflow and client changes are merged into `main`, create and push a tag whose **base version matches** `desktop-rs/src-tauri/tauri.conf.json`, `desktop-rs/src-tauri/Cargo.toml`, and `desktop-rs/package.json`. The accepted tag pattern is `vX.Y.Z-desktop.N`, where `N` is a positive preview iteration. For the current `0.1.0` version, create `v0.1.0-desktop.1` on a commit already included in `main`:

```sh
git switch main
git pull --ff-only
git tag v0.1.0-desktop.1
git push origin v0.1.0-desktop.1
```

The tag triggers four native builds. Each compiles the Rust companion in release mode and includes it as the Tauri sidecar. Only after **all four** installers pass does the workflow publish a GitHub **prerelease** with two macOS DMGs, one Windows NSIS `.exe`, one Linux `.deb`, and `SHA256SUMS`. Installer asset names contain the tag and exact Rust target triple, so the architecture is explicit. The preview remains excluded from GitHub's **Latest** release designation. A failed build leaves no published release; a failed upload may leave a draft that a rerun of the same workflow can resume. Re-running an already published tag verifies that its assets match the generated checksums.

To check the run and release after pushing a tag, open the repository's **Actions → Rust desktop clients** workflow, then the repository's **Releases** page. Release downloads are permanent assets, unlike the short-lived QA artifacts. No Apple signing/notarization or Windows signing secrets are required: these are **unsigned test builds**, so macOS Gatekeeper and Windows SmartScreen may warn. These previews have not yet completed full interactive QA across the operating systems and should not be presented as production-ready remote-control clients.

## Signing in through Pocket ID

Point the app at the **same HTTPS Gajae hostname** already registered with Pocket ID (e.g. `https://gjc.gleggers.com`). The embedded Gajae app follows its existing OIDC sign-in redirect and callback, so **no second Pocket ID OIDC client or new redirect URI is needed** for this phase. Cookies survive window close/restart, but they remain subject to Gajae server session expiry: the current server's idle expiration is 12 hours and the absolute maximum defaults to 7 days. `GAJAE_SESSION_MAX_HOURS` controls the maximum, not the idle timeout. Longer *desktop-only* sessions require an authenticated, revocable desktop session/token design; raising the general web timeout is not part of this change.

**Pocket ID passkey caveat:** OIDC redirects and callback URLs are unchanged, but the macOS WKWebView WebAuthn/passkey experience has **not** been tested against Pocket ID. Apple documents additional entitlement / associated-domain considerations for passkey use inside WKWebView; if the embedded sign-in fails, a system-browser OIDC handoff is the preferred solution, not disabling Pocket ID passkeys. Do not call authentication QA complete until this has been tested on each platform.

## Security design for future desktop remote control

The desktop settings toggle uses the signed-in Gajae session as the authorization to register the machine. No manual pairing token or second Trust click. Backend registration must verify the active user session; only canonical user-picked folders are shared, and the companion enforces a selected-root boundary. Remote shell commands remain separately authorized, not implied by sharing a folder. Disabling the toggle stops the outbound companion immediately and tries to revoke that device on Gajae. If the server is offline or sign-in has expired, the computer stops accepting calls locally, but the credential remains registered until reconnection/revocation; the UI reports this condition.

**Preview threat boundary:** Device registration is bound to the OIDC account, but existing remote-computer selection and agent tool dispatch are not yet per-request account scoped. If the Gajae server permits unauthenticated LAN access, a LAN user with app access may be able to direct the selected remote computer. Leave remote control off unless every client admitted to the server is trusted. Owner-scoped remote command admission must be implemented and tested before a production remote-control release.
