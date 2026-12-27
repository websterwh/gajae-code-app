/**
 * Narrow URL-only bridge from the Docker-served Gajae UI to the Rust native
 * browser. The desktop shell intercepts this custom navigation, and the
 * remote page is never granted generic Tauri IPC/filesystem permissions.
 */
type NativeDesktopWindow = Window & { __GAJAE_REMOTE_NATIVE__?: boolean };

export function hasRemoteDesktopNativeBrowser(): boolean {
  return typeof window !== 'undefined' && (window as NativeDesktopWindow).__GAJAE_REMOTE_NATIVE__ === true;
}

export function signInHref(): string {
  return hasRemoteDesktopNativeBrowser() ? '/api/auth/oidc/start' : '/login';
}

export function nativeDesktopBrowserHref(input = ''): string {
  const trimmed = input.trim();
  let address = 'https://www.google.com/';
  if (trimmed.length) {
    if (/^[a-z][a-z\d+.-]*:/iu.test(trimmed) && !/^https?:\/\//iu.test(trimmed)) {
      throw new Error('Invalid URL scheme for native browser.');
    }
    const candidate = /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (!/^https?:$/u.test(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('Native browser supports only HTTP(S) URLs without embedded credentials.');
    }
    address = parsed.href;
  }
  return `gajae-desktop://browser?url=${encodeURIComponent(address)}`;
}

export function openRemoteDesktopNativeBrowser(address?: string): boolean {
  if (!hasRemoteDesktopNativeBrowser()) return false;
  window.location.assign(nativeDesktopBrowserHref(address));
  return true;
}
