# Gajae Mobile (Rust/Tauri)

An Android client for an existing Gajae server. It contains no server and does nothing until it is connected to one. The app opens the server's own web interface, so features ship with the server; Rust and a small Kotlin plugin add what a web page cannot do on a phone.

- `client-core/`: address rules, server check and browser sign-in. No Tauri, tested on any host.
- `src-tauri/`: the app. `gen/android/` is checked in because it holds our Kotlin code and manifest.
- `ui/`: the connect screen, the only bundled page.

## Behaviour

- **Server addresses:** Use the local address of your Gajae server as the primary, and optionally enter its external address as a fallback. Both accept a hostname with an optional port (for example, `gjc.local:8443`) or a full origin (`https://gjc.example.com`). A bare hostname tries HTTPS first and HTTP only if nothing answers there; the result is saved. An address saved as HTTPS never falls back to HTTP. To change either address, long-press the app icon and choose *Change server*.
- **Connection order:** On startup and each time you tap *Connect*, the app checks the primary first. If it is unreachable or incompatible, the app tries the fallback. Leave the fallback blank to use just one address.
- **HTTP and untrusted certificates:** see [below](#http-and-untrusted-certificates). Both need your agreement once per address.
- **Sign-in:** your provider's page opens in a browser tab over the app and returns straight to it. It uses the server's existing callback URL, so the provider needs no change. The password form works inside the app.
- **Persistent login:** the server recognises the `GajaeMobile/<version>` user agent and gives the session a 30-day idle window, up to one year. An explicit `GAJAE_SESSION_MAX_HOURS` still caps it. Signing out or changing the sign-in policy revokes it.
- **Notifications:** Settings > Notifications subscribes the phone through UnifiedPush to the server's existing Web Push channel. Without a UnifiedPush app installed it uses Google Play services; no Firebase project is needed.
- **Files:** uploads use the Android picker; downloads are saved to Downloads.

## HTTP and untrusted certificates

The connect screen asks before it uses plain HTTP beyond loopback, or a certificate that public authorities do not vouch for (self-signed, private CA, expired or for another name). For a certificate it shows the SHA-256 fingerprint. Compare it with the one on the server:

```sh
openssl x509 -in cert.pem -noout -fingerprint -sha256
```

The answer is saved for that exact scheme, host and port. An accepted certificate is pinned: only that certificate passes, in the server check, the web view and downloads, and a different one asks again. This includes a routine renewal, so a private CA also asks after each renewal. Once an address connects over HTTPS, an earlier agreement to HTTP on the same host and port no longer counts. All other certificates get the normal checks.

What the app cannot change:

- **HTTP protects nothing.** Anyone on the network can read and change the traffic, including the password and session cookie. On another network, a different device can answer at the same local address. Prefer HTTPS or a VPN such as Tailscale.
- **Single sign-on uses the browser's own rules.** The sign-in tab does not know which certificate you accepted, so it shows its own warning, and some browsers or certificate settings (such as HSTS) allow no exception. It may also warn about HTTP. Many identity providers refuse an `http://` callback URL. Password sign-in stays inside the app and avoids all of this.
- **Some web features need HTTPS.** Over HTTP there is no microphone, so no voice input, and some copy buttons in Settings do not work. An accepted certificate counts as HTTPS here, except for service workers, which the app does not use.
- **Notifications** use Android rather than the browser's push, so they do not need HTTPS in the app. Browser push to the same server does.
- **Cookies:** the server marks its session cookie `Secure` only on HTTPS, so HTTP sign-in works, but switching an address from HTTPS to HTTP means signing in again. A proxy that always adds `Secure` breaks HTTP sign-in.
- **Downloads from a server with an accepted certificate** are saved by the app itself, because Android's download manager cannot accept one. They show no progress and stop if Android closes the app.

Android's cleartext block is off for the whole app because it cannot be set for an address chosen at run time. The web view itself opens only the connected address; links elsewhere go to the browser.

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
- Connect on the local network, restart off-network to check the external fallback, then restart on the local network to check the primary is preferred again.
- Connect over HTTP and to a self-signed HTTPS server: compare the fingerprint, chat, download a file, sign in with a password and with single sign-on. Replace the certificate and confirm the app asks again.
- Force-stop and reboot, then confirm the app is still signed in.
- Upload several files and a photo; download an export.
- Receive a notification with the app closed, and open its session by tapping it.
- Voice input, keyboard resizing, the Back gesture and *Change server*.
