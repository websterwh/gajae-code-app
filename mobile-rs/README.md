# Gajae Mobile (Rust/Tauri)

An Android client for an existing Gajae server. It contains no server and does nothing until it is connected to one. The app opens the server's own web interface, so features ship with the server; Rust and a small Kotlin plugin add what a web page cannot do on a phone.

- `client-core/`: address rules, server check and browser sign-in. No Tauri, tested on any host.
- `src-tauri/`: the app. `gen/android/` is checked in because it holds our Kotlin code and manifest.
- `ui/`: the connect screen, the only bundled page.

## Behaviour

- **Server address:** HTTPS only, except loopback. To change it, long-press the app icon and choose *Change server*.
- **Sign-in:** your provider's page opens in a browser tab over the app and returns straight to it. It uses the server's existing callback URL, so the provider needs no change. The password form works inside the app.
- **Persistent login:** the server recognises the `GajaeMobile/<version>` user agent and gives the session a 30-day idle window, up to one year. An explicit `GAJAE_SESSION_MAX_HOURS` still caps it. Signing out or changing the sign-in policy revokes it.
- **Notifications:** Settings > Notifications subscribes the phone through UnifiedPush to the server's existing Web Push channel. Without a UnifiedPush app installed it uses Google Play services; no Firebase project is needed.
- **Files:** uploads use the Android picker; downloads are saved to Downloads.

The page never receives Tauri IPC. It reaches native code only through `window.GajaeMobile`, which Android injects into the configured origin alone (`ShellPlugin.kt`, `src/utils/mobileShell.ts`).

The app needs a server built from the same version or later.

## Build

Requires JDK 21, Android SDK 36, NDK 28 and Node 22. Rust is pinned in `rust-toolchain.toml`.

```sh
export NDK_HOME="$ANDROID_HOME/ndk/<version>"
npm ci --include=dev
cargo test --locked --manifest-path client-core/Cargo.toml
npm run build:android
```

The release APK is unsigned; sign it with `apksigner` before installing.

## Release

1. Raise the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, then rebuild so the lockfiles follow. Android derives its version code from it, so every release needs a new version.
2. Push a tag `mobile-vX.Y.Z` on that commit.

`rust-mobile-client.yml` builds the APK, signs it and publishes a GitHub prerelease with `SHA256SUMS`. It is never marked *Latest*, which belongs to the companion.

The signing key is in the `mobile-release` GitHub environment, which only `mobile-v*` tags can use. GitHub cannot give it back, so keep an offline copy: without it, installed apps cannot be updated. The workflow checks the certificate fingerprint before publishing.

## Device checklist

Automated tests do not cover these. Check them on a real phone before a release:

- Single sign-on with a passkey, and password sign-in.
- Force-stop and reboot, then confirm the app is still signed in.
- Upload several files and a photo; download an export.
- Receive a notification with the app closed, and open its session by tapping it.
- Voice input, keyboard resizing, the Back gesture and *Change server*.
