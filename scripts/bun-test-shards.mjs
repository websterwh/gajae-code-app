// Measured file wall times (milliseconds) from production workflow 46347762486,
// Node 22 Bun lanes. Used only to balance CI; never to select or skip tests.
// Unknown/new files still participate with a conservative default weight.
const PROFILE = Object.freeze({
  "server/gjc-delegation-executor.bun.test.ts": 42790,
  "server/gjc-sdk-contract.bun.test.ts": 20010,
  "server/gjc-goal-session.bun.test.ts": 4450,
  "server/gjc-browser-backend.bun.test.ts": 4090,
  "server/gjc-mcp-autoload.bun.test.ts": 2770,
  "server/gjc-sdk-workflow-identity.bun.test.ts": 2000,
  "server/gjc-agent-tools.bun.test.ts": 1282,
  "src/components/chat/utils/composerDraftStorage.dom.bun.test.tsx": 10920,
  "src/components/settings/view/tabs/McpSettingsTab.dom.bun.test.tsx": 10840,
  "src/components/chat/hooks/composerFreeze.dom.bun.test.tsx": 7200,
  "src/components/chat/hooks/useChatComposerState.dom.bun.test.tsx": 5610,
  "src/components/updates/UpdatesPopup.dom.bun.test.tsx": 2770,
  "src/components/chat/hooks/useSteadyLabel.dom.bun.test.tsx": 2190,
  "src/components/chat/hooks/useWorkspaceTarget.dom.bun.test.tsx": 2140,
  "src/components/command-palette/sources/useSessionMessageSearch.dom.bun.test.tsx": 2000,
  "src/components/chat/hooks/composerDraftDurability.dom.bun.test.tsx": 1500,
  "src/components/chat/hooks/useGoalControls.dom.bun.test.tsx": 1260,
  "src/components/chat/view/ModelAndReasoningPicker.dom.bun.test.tsx": 1242,
  "src/components/chat/hooks/useChatSessionState.dom.bun.test.tsx": 1237,
  "src/components/sidebar/view/SidebarContent.filter.dom.bun.test.tsx": 1236,
  "src/hooks/useQueuedMessageAutoSend.dom.bun.test.tsx": 1103
});

function weight(file) {
  return PROFILE[file.replaceAll('\\', '/')] ?? 700;
}

// Deterministic largest-first allocation. Each discovered file appears in
// exactly one shard; execution remains serial and process-isolated per file.
export function splitBunTests(files) {
  const shards = [[], []];
  const totals = [0, 0];
  const ordered = [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of ordered) {
    const index = totals[0] <= totals[1] ? 0 : 1;
    shards[index].push(file);
    totals[index] += weight(file);
  }
  return shards.map(shard => shard.sort());
}
