//! Companion-side allowlist for agent-desktop commands.
//!
//! Mirrors the server's authoritative policy (`agent-desktop-capability.ts`,
//! the port of `cua-capability.ts`): the companion enforces its own copy so
//! a compromised or buggy server cannot make it run arbitrary commands, but
//! the server remains the source of truth for what is actually safe.
//!
//! Names here are the real MCP tool names `agent-desktop mcp` advertises via
//! `tools/list` (confirmed live against agent-desktop 1.2.0: `desktop_*`,
//! NOT the CLI command names used in agent-desktop's own docs - e.g. CLI
//! `list-apps` is MCP `desktop_list_apps`).
//!
//! Per explicit instruction, this exposes the full live tool surface (67
//! tools as of 1.2.0, covering all 60 documented CLI commands plus batch,
//! clipboard, cursor-overlay, notifications, permissions, session, skills,
//! trace, and version/status/wait helpers) rather than the earlier
//! conservative CUA-parity subset. `--headed` semantics (physical
//! input/focus theft for drag/hover/mouse-*/key-down/key-up) are still
//! gated by agent-desktop itself, not by this allowlist.
include!("tool_names.rs");

pub fn is_safe_command(command: &str) -> bool {
    SAFE_COMMANDS.contains(&command)
}
