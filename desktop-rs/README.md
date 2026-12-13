# Gajae Desktop (Rust/Tauri)

Gajae Desktop is a native macOS, Windows, and Linux client with two connection modes. Remote mode connects to an existing Gajae server and its ordinary web application. Standalone mode packages the Node server, Bun, GJC native core, frontend, production dependencies, and Rust supervisor for fully local operation without Docker or a production server. Neither mode replaces Gajae's existing cloud-independent deployment.

## Browser, identity, and remote computer control

- **Integrated native browser:** A native child webview is placed inside Gajae's existing browser panel. Each browser tab owns a separately labeled, live child webview; switching tabs hides the previous child without discarding its native navigation history. Address entry, navigation, loading, tab close, and panel resize use a narrowly scoped bridge. The browser does not require screenshots, JPEG streaming, a top-level native-browser window, or an iframe for third-party websites such as Amazon. The ordinary *web-only* app cannot bypass third-party frame restrictions and retains its existing iframe/browser fallback.
- **Trust isolation:** Only the configured trusted workspace origin receives an ephemeral native-browser bridge token. The bundled settings webview alone is granted Tauri IPC capabilities. Third-party child webviews and Pocket ID redirect pages have no settings, shell, filesystem, or device-control Tauri permissions. Avoid adding remote `workspace`/browser webviews to `capabilities/default.json`.
- **Standalone runtime:** The Rust supervisor provisions a protected local database, owner-only data/workspace directories and a `077` child-process umask, issues a single-use bootstrap nonce, and starts the bundled server on loopback. Workspace API and supervisor shutdown credentials are independent; the supervisor-only credential is stripped from worker environments. The Node process and its GJC workers share a supervised process group/Windows Job Object so unexpected exits and shutdown cannot leave orphaned workers. Local workspaces, sessions, MCP servers, skills, and files persist across restarts. Remote enrollment, package management, and remote-only shared-folder grants are rejected in standalone mode at both the UI and backend.
- **Pocket ID desktop sign-in:** An installation starts a one-use, short-lived approval request in a separate, unprivileged native authentication window. Sign-in and WebAuthn/passkey approval use the server's existing Pocket ID configuration; the authentication webview receives no workspace bridge token or privileged native IPC. The user does not copy a pairing code. On approval, server-bound per-installation bearer proofs are exchanged; renewal rotates both the access and renewal proofs. The server maintains independently revocable, expiring desktop credentials without extending ordinary web cookie lifetimes. The remote React app never receives the native renewal bearer.
- **OS credential vault:** The installation's renewal secret belongs in macOS Keychain, Windows user-scoped DPAPI, or the Linux Secret Service (`secret-tool`, from `libsecret-tools`). Inability to unlock the vault fails closed. The sidecar receives a separate, access-only credential file; the native app removes the file at shutdown/disable and recreates it from a valid vault credential when a companion starts. Never place renewal proofs in plain JSON settings, sidecar `--state`, shell argv, or browser JavaScript.
- **Workspace restore:** An authorized native installation can obtain a 30-second, one-use bootstrap ticket that sets a scoped HttpOnly desktop-linked session cookie. Ordinary web sessions remain unchanged. On an application restart, the native Rust host attempts bootstrap off the UI thread and then opens Gajae. Revoking a native installation invalidates its renewal proof, active sidecar authorization, and desktop-linked sessions on the server.
- **Owner-scoped remote control:** A desktop is enrolled under the Pocket ID identity that approved it. Its stable device ID survives credential renewal and same-owner reauthorization; access/renewal proofs rotate in the OS vault and on the server without creating a duplicate device. Revoked IDs cannot be reused, and disabled or differently owned registrations cannot be adopted. HTTP, chat websocket, internal computer automation, and remote-hub credential checks enforce the device owner. The prominent per-device toggle is in native Settings. An unpaired/new legacy companion flow remains distinct and must never bypass a revoked native installation's owner binding.
- **Scoped local folders:** A local OS folder picker persists multiple canonical grants across desktop launches. The bundled Rust companion receives repeated `--folder=<canonical path>` arguments and exposes `local_read_file`, `local_write_file`, `local_list_files`, and `local_search` only within its `cap-std` directory capabilities. No folder grant implicitly adds `--shell` or permits `local_exec`. Persisted symlink-retargeted grant paths are refused on restart.
- **OS features:** Native notifications and menu bar/tray actions are included. The tray and Settings browser action open the *integrated* Gajae browser panel, not a separate native browser window. Closing the workspace hides it; Quit terminates the sidecar.

Implementation and automated tests do not alone prove real Pocket ID login, passkey behavior, browser-tab history preservation in an actual GUI, OS notifications, or physical cross-device control. Each must receive interactive smoke testing on real target installations before a production readiness claim. The GitHub installers are currently unsigned previews.

## Local checks and builds

From the repository root:

```sh
npm run typecheck
cargo test --locked --manifest-path companion-rs/Cargo.toml local::tests
cargo fmt --manifest-path desktop-rs/src-tauri/Cargo.toml -- --check
cargo test --locked --manifest-path desktop-rs/src-tauri/Cargo.toml
cargo build --locked --release --manifest-path companion-rs/Cargo.toml
triple="$(rustc -vV | sed -n 's/^host: //p')"
mkdir -p desktop-rs/src-tauri/binaries
cp companion-rs/target/release/agent-desktop-companion "desktop-rs/src-tauri/binaries/agent-desktop-companion-${triple}"
npm ci --prefix desktop-rs
(cd desktop-rs && npm run build:macos)
```

Use the corresponding `build:windows` or `build:linux` target on those operating systems. The [desktop workflow](../.github/workflows/rust-desktop-clients.yml) packages the Rust sidecar, tests desktop Rust code, and produces four unsigned installer variants: macOS Apple Silicon and Intel DMGs, Windows x64 NSIS, and Linux x64 DEB. Its pull-request and manual runs produce expiring QA artifacts without publishing releases.

Linux requires GTK3, WebKitGTK 4.1, system tray libraries, and an available *unlocked* Secret Service collection. If `secret-tool` is missing, install `libsecret-tools`; the app will refuse native persistent authorization rather than write a plaintext fallback. Windows needs WebView2 and macOS uses WKWebView. Desktop OS permissions (such as screen recording/accessibility) may be required for actual computer control.

## Publishing successor previews safely

Keep all published desktop tags and installers intact. Increment the desktop suffix for each successor. The workflow validates a tag of form `vX.Y.Z-desktop.N` against all three versions and requires the tagged commit be on `main`.

1. Finish source integration, targeted and broad tests, and macOS/Windows/Linux QA builds on a pull request. Fix any actual failures before merge.
2. Merge the reviewed implementation into `main`, without changing SSH configuration or existing tag/assets.
3. Push a **new** tag pointing to that main commit (for example `v0.1.0-desktop.4`) only after the merge and validation.
4. Confirm that all four native build jobs finish and the prerelease contains four installers plus `SHA256SUMS` before representing it as published.
5. Verify Docker image publication from the `main` workflow separately from updating the user's running container. Publishing to GHCR alone does not deploy the updated image to a server.

The release process deliberately does not sign or notarize these installer previews. Keep macOS Gatekeeper and Windows SmartScreen warnings in mind. Do not relabel preview installers as signed production builds.

## Native integration probes

From the repository root, build the debug desktop binary with the companion staged. On a macOS test account with no saved desktop settings, quit Gajae Desktop and run `node desktop-rs/tests/native-browser.mjs`. The probe refuses to overwrite existing settings. Add `--notifications` to check the authenticated notification WebSocket and logout while a child stays open. It renders InteractiveBrowser in the real Tauri workspace against loopback pages and checks independent popup tabs, address submission, history, resize, close, IPC denial and token isolation.

Run `cargo run --locked --manifest-path desktop-rs/src-tauri/Cargo.toml --example vault_probe` to exercise the production credential backend with a disposable random account. The probe writes, rotates, reads and deletes the record. It does not enroll a device.

## Runtime smoke checklist

- Load `https://amazon.com` inside the existing browser panel. Open two other tabs, navigate within both, switch repeatedly, confirm native back/forward history and tab-close cleanup; test third-party/origin isolation.
- Complete Pocket ID sign-in with a real passkey in the separate native authentication window. Restart Gajae Desktop, verify the same owned installation and web session restore, rotate credentials, and revoke it from an independent session; confirm immediate denial of subsequent remote calls.
- Enable remote control, add two real directories, restart the desktop app, reconnect, and exercise all four local file tools from an authenticated browser on **another device**. Check traversal, symlink escape, and unauthorized device/owner attempts; verify `local_exec` remains unavailable.
- Check native notification delivery, menu bar/tray actions, folder picker, shutdown, network reconnect, startup without a credential, and offline/locked vault behavior on each OS.

### Native session and remote folder integration

Use an unlocked test account and Node 22. Run these from the repository root with dependencies installed.

```sh
cargo build --locked --manifest-path companion-rs/Cargo.toml
cargo build --locked --manifest-path desktop-rs/src-tauri/Cargo.toml --example session_probe
TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx --test server/modules/automation/native-session.integration.ts
```

The fixture uses a temporary database, two temporary folders, an isolated OS vault key, loopback HTTP and WebSockets, and a real companion process. It substitutes a local owner session and form submission for interactive Pocket ID consent. Separate Rust processes exercise enrollment, session restore, interrupted renewal after access expiry and denial after independent revocation. No desktop automation driver or shell is enabled. The test deletes its vault item and temporary files during teardown. Physical passkey, OS picker and cross-machine checks remain separate.
