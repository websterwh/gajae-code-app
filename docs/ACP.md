# ACP agents (experimental)

ACP connects the app to an installed coding agent, not a model API. Native Gajae chats are unchanged.

## Enable in Docker

Set environment variables on the app container and recreate it:

```yaml
environment:
  GAJAE_ACP_REGISTRY: "1"
  GAJAE_ACP_WORKSPACE: /workspace
```

The ACP entry appears in the main app shell. Browse the official agent registry, review an agent and version, then explicitly enable it. Pinned npm and Python distributions are downloaded on first launch via npx/uvx (the relevant runner must be installed). Checksum-backed ZIP/TAR binaries for the server OS and architecture are downloaded, verified and extracted into the app data directory; Python 3 is required. Unsupported distributions, environment-dependent registry entries and archives without checksums require manual setup. Registry updates are explicit, not unattended. Old binary versions and package runner caches are not automatically removed.

To configure a locally installed agent instead, use its official launch instructions. For example:

```yaml
environment:
  GAJAE_ACP_AGENTS: '[{"id":"antigravity","name":"Antigravity","command":"agy","args":["acp"]}]'
  GAJAE_ACP_WORKSPACE: /workspace
```

The example assumes the installed CLI exposes that command. The official registry can instead install the published Antigravity ACP binary. Multiple entries/custom agents are supported. Do not put secrets in browser-visible configuration. The preview is disabled in desktop mode until restart admission is integrated.

Set `protocolVersion: 2` in an operator agent entry, or select v2 preview in the registry before enabling an agent, to request v2 negotiation. v1 remains default. The v2 adapter supports basic text turns, idle-state completion, resume and agent-driven auth/config options; full v2 conformance, background/subagent upserts, terminal display and richer content are not certified.

Optional operator-defined stdio MCP entries use the ACP schema: `mcpServers: [{ "name": "example", "command": "/path/to/trusted-mcp", "args": [], "env": [] }]`. v2 requires the agent to advertise stdio MCP support. The app does not offer browser-supplied MCP executables.

## Sessions

Open **ACP agents (experimental)**, choose an installed agent, and select a directory under the configured workspace. The current project can supply the starting directory. Use existing login or the agent's advertised protocol-driven auth method. If the agent requires interactive terminal login, sign in using its official CLI inside the container instead.

Text messages, thinking, tool updates, permissions, advertised slash commands, model/config controls and usage events appear when the agent provides them. Stop cancels the foreground turn. Archive releases the process and saves the transcript. Close and delete removes app history (not the agent's own transcript). Saved conversations survive server restart under `GAJAE_ACP_HISTORY` (defaults beside DATABASE_PATH, normally /data/acp-history); resume creates a new live session from the agent-owned ID when supported. Bounded event history is saved atomically; the last second of updates may be lost on abrupt termination.

## Limits and trust

- Agents run with the server user's privileges and inherited environment, not in a sandbox. The workspace check constrains the initial working directory, not the agent's filesystem access. Registry installation is an explicit operator opt-in and every selected agent is trusted code. Use a separate container for stronger isolation.
- Only supported pinned packages or platform-matched, verified archives are installed. Unknown formats, unverified binaries and registry environment overrides are rejected. Downloads may consume substantial disk space.
- The app does not advertise ACP v1 client filesystem or terminal execution services; agents can use their own tools. Interactive terminal authentication, full v2 conformance and complete rich content rendering remain outstanding.
- ACP sessions appear in the main shell but use a separate chat pane and saved history; they do not participate in native GJC worktrees, jobs, notifications, automations or workflows. Agent-native commands are not Gajae workflow implementations.
- Use interactive sessions only where required by provider terms. Do not use consumer subscriptions for unattended third-party orchestration or as a model API.
- Shutdown terminates the direct ACP child; descendant cleanup is not guaranteed. Up to eight live sessions are supported, with idle expiry and bounded event history.

## Testing

Run on the supported Node version:

```sh
node --test server/modules/acp/*.test.js
```

The ordinary server-node test suite includes transport, API, history, registry, checksum and v2 lifecycle tests. Real-agent testing requires an installed agent and authorized credentials. The PR remains experimental until CI and real-agent compatibility are verified.
