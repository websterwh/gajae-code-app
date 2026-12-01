# Interactive web browser

The web client has a Browser button for a selected session. It runs Chromium on the server, using a private DevTools pipe rather than a remote debugging listener. The browser is launched on demand, reuses one on-disk profile and creates a separate target per app session. Only a visible panel polls screenshots. Hide preserves the page; Close tab removes the target. New agent turns use the interactive browser only when their own session has an open target; otherwise the existing GJC browser configuration remains in effect. Existing native desktop WebView behavior is unchanged.

For non-Docker deployments, enable the web browser with GJC_WEB_CHROMIUM=1. Set GJC_CHROMIUM_PATH to an installed executable if it is not at a known path. GJC_CHROMIUM_PROFILE overrides the default profile directory beside the application database; mount it on persistent storage. The Docker image includes Chromium. The Chromium sandbox is required by default. The Docker image launches Chromium as a dedicated unprivileged account (UID/GID 10001), even though the app runs as root. A Linux host running the server as root must set GJC_CHROMIUM_UID and GJC_CHROMIUM_GID to a dedicated account. A container without Chromium sandbox support requires explicit GJC_CHROMIUM_NO_SANDBOX=1; this disables Chromium's sandbox and must only be used in a separately isolated, least-privileged deployment. The profile's parent must be traversable by the browser account. Do not use it in a privileged container or expose the app without authentication. Shared profile means shared cookies and storage, not isolated accounts: this is for a single trusted app operator. No raw DevTools port is exposed. Browser downloads are disabled.

The browser panel supports navigation, history, reload, click, scroll, keyboard and text entry. It intentionally does not yet support arbitrary key chords, file uploads, downloads, pop-up/tab management, or video-rate streaming.


## Startup failures

A failed launch stops the opening indicator and offers **Retry opening browser**.
The error distinguishes sandbox initialization, a locked profile, and directory
permissions when Chromium reports those causes. The server records at most 8 KiB
of startup stderr; it does not log typed browser text or frame content. The web
console records the failed endpoint and HTTP status without request bodies.

For a sandbox failure, inspect the host/container namespace and sandbox policy.
For a permission failure, check that the dedicated browser UID can traverse every
parent of `GJC_CHROMIUM_PROFILE` and write the profile itself. For a profile lock,
stop the other process using that profile or choose a separate persistent profile.
A broken control pipe terminates only the app-owned child so it cannot hold the
profile lock during retry. The app never silently disables Chromium sandboxing.

On narrow screens the interactive browser fills the content area; Hide returns
to chat and preserves the session's browser page. A launch failure still blocks
navigation, input, screenshots, and multi-session browser QA until the deployment
problem is corrected. Successful local tests do not establish that a deployed
container has working sandbox support.
