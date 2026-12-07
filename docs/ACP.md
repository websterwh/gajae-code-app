# ACP agents

## Native Antigravity ACP (SDK 0.22.4 and later when verified)

When the embedded SDK contains the reviewed Antigravity ACP provider, Settings → ACP agents switches to the native Antigravity settings page. Set the executable (default `agy` on PATH), retain the recommended Gajae bridge mode, and sign in with the CLI on the server. Test connection discovers models through the native SDK; choose an `agy/…` model in the ordinary model picker. Changes are saved in the app database and applied at the next worker launch; if a worker is already running, restart the app after active sessions finish. No manual Docker environment variables are required. In bridge mode, only one-time ACP permission requests for the active session's advertised Gajae MCP tools are approved; Gajae still handles tool execution and its own permission checks. Other ACP actions are denied. Native agent mode is optional and does not support Gajae maintenance calls; its permission requests default to deny. The app preserves the SDK 0.22.3 quota fetcher and refresh support for existing legacy Google Antigravity OAuth accounts only. These report their 5-hour and weekly limits separately from native ACP, whose per-turn usage does not expose subscription quota windows. No old model execution or new legacy sign-in is restored. Refresh requires a still-valid legacy grant and reachable Google quota endpoint.

The standalone experimental ACP integration is disabled when the native provider is present. Existing standalone history files are not migrated or deleted. The following instructions apply only to older SDK builds.

ACP connects the app to an installed coding agent, not a model API. Native Gajae chats are unchanged.

## Enable from web Settings

Open **Settings → ACP agents**, switch on **Enable ACP** and confirm the trust prompt. No ACP-specific environment variables or container restart are required. Settings and installed agent selections are stored beside the app database, normally in `/data/acp-history`.

Load the official registry, search for an agent and review its version before installing. Pinned npm and Python distributions are downloaded on first launch via npx/uvx (the relevant runner must be installed). Checksum-backed ZIP/TAR binaries for the server OS and architecture are downloaded, verified and extracted into the app data directory; Python 3 is required. Unsupported distributions, environment-dependent registry entries and archives without checksums require manual setup. Registry updates are explicit, not unattended. Old binary versions and package runner caches are not automatically removed.

For an already installed executable, use **Add custom agent**. The configuration is JSON, for example:

```json
{"id":"antigravity","name":"Antigravity","command":"agy","args":["acp"]}
```

The example assumes the installed CLI exposes that command. The registry can instead install a published compatible ACP binary. Set `protocolVersion: 2` in custom configuration, or select v2 preview before installing a registry agent. v1 remains the default. Do not put secrets into the custom configuration form.

Optional trusted stdio MCP entries use the ACP schema: `mcpServers: [{ "name": "example", "command": "/path/to/trusted-mcp", "args": [], "env": [] }]`. v2 requires the agent to advertise stdio MCP support. Custom executable and MCP configuration are trusted owner-level settings, never per-message inputs. Desktop mode remains disabled until restart admission is integrated.

## Sessions

Open **ACP agents (experimental)**, choose an installed agent, and select a directory under the configured workspace. The current project can supply the starting directory. Use existing login or the agent's advertised protocol-driven auth method. If the agent advertises terminal authentication, choose that method, confirm its launch arguments and environment names, and follow the in-browser login console. The app starts a separate PTY, forwards input and navigation keys, and reconnects the agent after login exits successfully. The console renders plain terminal text (not a full-screen terminal emulator). Login output and input are not saved in chat history. Agents that require unsupported interactive UI or browser callbacks may still need their own CLI.

Text messages, thinking, tool updates, permissions, advertised slash commands, model/config controls and usage events appear when the agent provides them. Stop cancels the foreground turn. Archive releases the process and saves the transcript. Close and delete removes app history (not the agent's own transcript). Saved conversations survive server restart beside the app database (normally /data/acp-history); resume creates a new live session from the agent-owned ID when supported. Bounded event history is saved atomically; the last second of updates may be lost on abrupt termination.

## Gajae workflows

Choose a workflow in the ACP composer or type its name followed by a goal: `/deep-interview`, `/ralplan`, `/ultragoal` or `/autoresearch`. When the agent advertises the corresponding native command, the app dispatches it directly. Otherwise the app adapts the installed Gajae workflow instructions into a user-initiated prompt using the selected agent's own tools. This does not recreate the native GJC job manager, durable goal state or delegation APIs. No third-party subscription orchestration is performed by the app.

## Limits and trust

- Agents run with the server user's privileges and inherited environment, not in a sandbox. The workspace check constrains the initial working directory, not the agent's filesystem access. Registry installation is an explicit operator opt-in and every selected agent is trusted code. Use a separate container for stronger isolation.
- Only supported pinned packages or platform-matched, verified archives are installed. Unknown formats, unverified binaries and registry environment overrides are rejected. Downloads may consume substantial disk space.
- The app does not advertise ACP v1 client filesystem or terminal execution services; agents can use their own tools. Full v2 conformance and complete rich content rendering remain outstanding.
- ACP sessions appear in the main shell but use a separate chat pane and saved history; they do not participate in native GJC worktrees, jobs, notifications or automations. The workflow bridge uses native advertised commands where available and portable prompts otherwise.
- Use interactive sessions only where required by provider terms. Do not use consumer subscriptions for unattended third-party orchestration or as a model API.
- Shutdown terminates the direct ACP child; descendant cleanup is not guaranteed. Up to eight live sessions are supported, with idle expiry and bounded event history.

## Testing

Run on the supported Node version:

```sh
node --test server/modules/acp/*.test.js
```

The ordinary server-node test suite includes transport, API, history, registry, checksum, settings, terminal login, workflow and v2 lifecycle tests. Real-agent testing requires an installed agent and authorized credentials. The PR remains experimental until CI and real-agent compatibility are verified.
