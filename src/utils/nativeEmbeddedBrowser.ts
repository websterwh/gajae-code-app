/**
 * The remote web UI has no Tauri invoke permission. The desktop shell injects
 * this short-lived token only into the configured Gajae origin, and intercepts
 * requests to this navigation scheme before they leave the webview.
 */
type NativeBrowserWindow = Window & {
  __GAJAE_REMOTE_NATIVE__?: boolean;
  __GAJAE_NATIVE_BROWSER_TOKEN__?: string;
};

export type NativeBrowserBounds = { x: number; y: number; width: number; height: number };
export type NativeBrowserAction = 'open' | 'ensure' | 'bounds' | 'hide' | 'back' | 'forward' | 'reload' | 'close' | 'close-all';
export type NativeBrowserEvent = {
  id: string;
  kind: 'loading' | 'loaded' | 'title' | 'error' | 'popup';
  url?: string | null;
  title?: string | null;
};

export function hasNativeEmbeddedBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  const remote = window as NativeBrowserWindow;
  return remote.__GAJAE_REMOTE_NATIVE__ === true
    && typeof remote.__GAJAE_NATIVE_BROWSER_TOKEN__ === 'string'
    && remote.__GAJAE_NATIVE_BROWSER_TOKEN__.length > 0;
}

export function nativeBrowserRequestUrl(
  id: string,
  action: NativeBrowserAction,
  token: string,
  options: { url?: string; bounds?: NativeBrowserBounds } = {},
): string {
  const params = new URLSearchParams({ token, id, action });
  if (options.url !== undefined) params.set('url', options.url);
  if (options.bounds) {
    for (const [key, value] of Object.entries(options.bounds)) params.set(key, String(value));
  }
  return `gajae-desktop://panel?${params.toString()}`;
}

export function sendNativeBrowserRequest(
  id: string,
  action: NativeBrowserAction,
  options: { url?: string; bounds?: NativeBrowserBounds } = {},
): boolean {
  if (!hasNativeEmbeddedBrowser()) return false;
  const token = (window as NativeBrowserWindow).__GAJAE_NATIVE_BROWSER_TOKEN__!;
  window.location.assign(nativeBrowserRequestUrl(id, action, token, options));
  return true;
}
