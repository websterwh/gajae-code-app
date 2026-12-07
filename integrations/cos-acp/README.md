# Chat on Steroids ACP adapter (experimental)

This standalone Node.js 22+ program speaks ACP v1 JSON-RPC over stdio. Gajae's existing **Settings → ACP agents → Add custom agent** launches it. It forwards interactive, user-initiated prompts to CoS's documented local control API, not the worker delegation API, Codex, or an OpenAI-compatible inference endpoint. No SDK patch or native Gajae provider change is required.

## Setup (CoS on macOS/Linux, Gajae in Docker)

1. Install Chat on Steroids, complete its browser and Core MCP setup, and connect your own account. In CoS Settings → General → For developers enable **Local control API** and **Allow actions**. Workers are not required.
2. Run the adapter as the same OS user as CoS. Install Node 22+ on that machine. Save `cos-acp.mjs` under a stable absolute path without spaces, e.g. `~/.local/bin/cos-acp.mjs`. It has no npm dependencies. It reads CoS's per-start loopback endpoint and bearer token directly; do not copy the token into Gajae or expose the port publicly.
3. In CoS, add the actual Gajae workspace as a project. For Gajae Docker, create a CoS **Folder on a server (SSH)** project targeting your Gajae container's SSH server and the exact absolute directory (for example `/workspace/my-project`). Test the project's SSH credentials in CoS, and set its tool access permissions. Start one ordinary test chat in that project in CoS. Find its UUID from the local API:

   ```sh
   node ~/.local/bin/cos-acp.mjs --list-projects
   ```

   This lists project IDs seen in recorded chats and an example chat title, not unvisited projects. Identify the correct project; do not choose by guess. If there is no output, create the project chat first.
4. On the CoS host, create `~/.config/cos-acp/config.json` (restrict the containing directory to your account):

   ```json
   {
     "projects": {
       "/workspace/my-project": "REPLACE_WITH_COS_PROJECT_UUID"
     }
   }
   ```

   Replace the example path and UUID. Add one entry per Gajae workspace. Paths match exactly after POSIX normalization; use the actual ACP cwd, not a parent mapping. Unmapped paths are refused. The adapter persists private ACP session metadata in a `sessions` directory next to this file. Back it up if you want to resume those sessions; it contains IDs, paths and model selections but no API token.
5. Since CoS's API is loopback-only, the adapter must run on the CoS machine. When Gajae runs on another machine, use SSH **only as ACP stdio transport** (not cos-bridge or delegation). Enable SSH on the CoS host, set up a key and verify its host key from the Gajae container. Make sure the remote Node and script absolute paths are correct and contain no spaces. Test with the Gajae container's shell:

   ```sh
   ssh -T -o BatchMode=yes cos-host /opt/local/bin/node /Users/YOUR_USER/.local/bin/cos-acp.mjs --list-projects
   ```

   Replace the SSH host alias, executable and script paths. For a Linux host use the corresponding Linux paths. Keep SSH credentials in Gajae's persistent SSH configuration; no tokens in ACP settings. Do not use `StrictHostKeyChecking=no`.

6. In Gajae enable ACP, then add this custom agent (replace the examples):

   ```json
   {
     "id": "cos-acp",
     "name": "ChatGPT (Chat on Steroids)",
     "command": "ssh",
     "args": ["-T", "-o", "BatchMode=yes", "cos-host", "/opt/local/bin/node", "/Users/YOUR_USER/.local/bin/cos-acp.mjs"],
     "protocolVersion": 1
   }
   ```

   If Gajae and CoS are actually running as the same user in the same OS environment, use `node` as command and the absolute script path as its sole argument instead. Optional adapter args: `--config /absolute/config.json` and `--data-dir /absolute/cos-user-data`. Open a mapped project and select the ACP agent. No Gajae image rebuild is required for the custom agent.

## Supported behavior

- ACP initialize, new/load, text prompt, model/effort selection and cancellation.
- A model/effort pair appears as a single ACP model choice, plus a choice to keep CoS's current model. Refresh CoS's model picker if it has not yet discovered the catalog.
- Prompts create a CoS conversation on first send; subsequent messages reuse its ID. ACP updates follow recorded CoS events by polling roughly once per second, emitting text deltas and recorded tool calls. This is not token-level streaming. Revisions that cannot be represented as appended text are labeled. CoS limits exposed message and tool text to 4,000 and 2,000 characters respectively; see the original CoS conversation for full output. Images and ACP-injected MCP servers are not supported.
- Stop requests use the specific observed CoS turn ID, and only the recorded end is considered completion. If the first message is still opening, CoS may refuse cancellation; the adapter watches for the turn and requests Stop when attributable. CoS remains the source of truth.
- Do not independently send messages in the same CoS chat while using ACP. The adapter correlates events to its submitted input ID or returned message ID; it refuses known active turns and does not retry sends with unknown delivery. After a failure, inspect CoS before retrying. If a first prompt never reached CoS, create a new ACP session. If a pending message cannot be matched to a confirmed turn end, the adapter refuses to resume it.
- Permission prompts, browser setup, tool authorization and any account login stay in CoS; they are not implemented as Gajae permission cards. This adapter does not grant additional capabilities or override refusals. Gajae's ACP cwd mapping is not itself a filesystem sandbox; use the CoS project's actual permissions.
- Use only interactive workflows allowed by the relevant provider and workspace terms. CoS uses an unofficial browser integration, not a public model API. The adapter does not evade quota or access restrictions.

## Test

From the Gajae source checkout:

```sh
node --check integrations/cos-acp/cos-acp.mjs
node --test server/modules/acp/cos-acp.test.js
```

The test exercises Gajae's existing ACP client against a fixture CoS HTTP server. It does not authenticate against ChatGPT or establish live compatibility with a user's CoS instance.

Upstream: [CoS local control API](https://github.com/totec448-spec/chat-on-steroids/blob/main/docs/setup.md#local-control-api), [wire contract](https://github.com/totec448-spec/chat-on-steroids/blob/main/src/shared/control-api.ts), [Gajae ACP](../../docs/ACP.md).
