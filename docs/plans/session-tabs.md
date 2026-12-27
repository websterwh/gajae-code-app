# Session tabs (opt-in)

Settings → Appearance → Session tabs: disabled by default, Compact or Browser style.

- Navigation only. Selecting, closing, reordering, or hiding tabs never issues a runtime stop/delete command. Closed running sessions remain in the background menu and project tree.
- Opening a regular session or observing a running session opens its tab; explicit dismissal prevents automatic reopening. Tab layout is stored per browser and, with *Sync tabs across devices* on (the default, set per device), shared through `/api/user/session-tabs`. Concurrent changes are merged (`sessionTabsSync.ts`). Draft tabs, the viewed session and the appearance stay local.
- Work keeps blocked, unread and needs-input rows; the running rows are omitted while the strip is visible.
- Quick Chat intentionally retains its disposable semantics; the tab strip is hidden during Quick Chat rather than treating it as a regular durable session.
- Existing durable composer draft storage is reused. Full scroll restoration across paged histories needs separate verification/implementation.
- Pin protects from Close other tabs; Close all is explicit and closes every tab. The plus button uses the current project's existing new-session flow.

Manual acceptance: run a session, switch to another project, close the running tab, reopen from background menu, verify no stop/delete event and the session is still processing. Check both styles, disabled mode, reload, mobile overflow, pin/reorder, keyboard access and unsent drafts.
