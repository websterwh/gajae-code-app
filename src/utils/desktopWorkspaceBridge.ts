type WorkspaceWindow = Window & {
  __GAJAE_REMOTE_NATIVE__?: boolean;
  __GAJAE_LOCAL_NATIVE__?: boolean;
  __GAJAE_NATIVE_BROWSER_TOKEN__?: string;
};

export function isNativeWorkspace(): boolean {
  return typeof window !== 'undefined' && (window as WorkspaceWindow).__GAJAE_REMOTE_NATIVE__ === true;
}

type WorkspaceEvent = { action: 'open-settings'; section: 'devices' } | { action: 'open-external'; url: string };

export function desktopWorkspaceRequestUrl(event: WorkspaceEvent, token: string): string {
  const params = new URLSearchParams({ token, id: 'workspace', action: event.action });
  if (event.action === 'open-external') params.set('url', event.url);
  return `gajae-desktop://panel?${params.toString()}`;
}

export function sendDesktopWorkspaceEvent(event: WorkspaceEvent, navigate: (url: string) => void = url => window.location.assign(url)): boolean {
  if (!isNativeWorkspace()) return false;
  const token = (window as WorkspaceWindow).__GAJAE_NATIVE_BROWSER_TOKEN__;
  if (!token) return false;
  try {
    navigate(desktopWorkspaceRequestUrl(event, token));
    return true;
  } catch {
    return false;
  }
}

export function isLocalNativeWorkspace(): boolean {
  return typeof window !== "undefined" && (window as WorkspaceWindow).__GAJAE_LOCAL_NATIVE__ === true;
}
