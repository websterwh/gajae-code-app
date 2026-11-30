# Chat and Code modes

The sidebar separates ordinary Chat conversations from Code projects. Chat sessions are persisted in the app-managed gajae-conversations-v1 workspace rather than the last-selected repository. Code remains the original GJC tool set with project, git, worktree and coding workflow controls. Chat uses a separate prompt and an explicit conversational tool allowlist, disables extension/skill/MCP discovery, shell and host/computer tools, and refuses unknown active tools before prompting. Model selection, attachments, session history, and scheduled messages are shared infrastructure. Existing sessions remain Code; Chat conversations cannot move to or from code directories. Browser tools still follow the normal configured backend unless an interactive page is explicitly opened.

Chat mode is a product tool policy, not an OS-level sandbox for a trusted operator or a guarantee about external browser sites.
