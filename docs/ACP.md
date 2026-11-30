# Experimental ACP agents (protocol v1)

ACP connects this app to a locally installed coding **agent**, rather than a model API. Native Gajae chats are unchanged.

## Enable in a self-hosted server

Install and authenticate a trusted ACP agent inside the same container (using its official instructions). Ensure the executable is available to the server and its credential/config directory is on a persistent volume if required. See the [ACP registry](https://github.com/agentclientprotocol/registry) for agent-specific distribution and launch instructions.

Set these environment variables on the app container and recreate it:

```yaml
environment:
  GAJAE_ACP_AGENTS: '[{"id":"antigravity","name":"Antigravity","command":"agy","args":["acp"]}]'
  GAJAE_ACP_WORKSPACE: /workspace
```

The example assumes `agy acp` is installed and is compatible with ACP v1. Substitute the actual command and argument array from your agent's documentation. Multiple entries and custom agents are supported. Do not put secrets in the JSON. If no agents are configured, the preview link is hidden. Desktop mode is disabled until restart admission is integrated.

Open **ACP agents (experimental)** from the main app, or visit `/acp`. Select an agent, choose an absolute working directory under the configured workspace, and create a session. Use the agent's existing login or advertised authentication method if necessary. Send messages, review updates and permissions, cancel a turn or close a session. When advertised, select configuration options and resume an agent-owned conversation using its ID.

## Limits and trust

- Only an operator-configured executable and argument array may be launched; the browser cannot install packages or supply a command. Registry browsing is a link, not an automatic installer.
- Agents run with the server user's privileges and inherited environment, not in a sandbox. The workspace validation constrains the starting directory, not the agent's filesystem access. Install only trusted agents; do not treat ACP permissions as a security boundary. Use a separate container for stronger isolation.
- Only ACP v1 stdio is implemented. Compatibility depends on each agent; v2-only agents, client filesystem/terminal services, MCP attachment and authentication requiring interactive terminal input are not supported yet. Use the official agent CLI for login when needed.
- Sessions/events are in memory (up to eight live sessions; bounded event history, idle expiry); browser refresh can reconnect to live sessions. After server restart, the preview does not retain its own session index. Agent-owned transcripts may be resumed manually if the agent advertises loadSession.
- The preview is separate from native chat, worktrees, notifications, automations, Gajae workflows, and native session usage/cost tracking. It does not change provider terms or grant API access.
- Use manual interactive sessions only where required by the provider's terms. Do not use consumer subscriptions as unattended orchestration or as a proxy model API.
- Shutdown requests termination of the immediate agent child; agent-specific descendant process cleanup is not guaranteed.

## Testing

The regular server-node test suite discovers the ACP client and route tests. For a focused run on the supported Node version:

```sh
node --test server/modules/acp/acp-client.test.js server/modules/acp/acp.routes.test.js
```

Mock agents exercise negotiation, Unicode streaming, permission responses, cancellation, crash handling, timeouts, workspace and owner boundaries. Test real agents with your own authorized credentials separately.
