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

// The SDK contract suite is unusually resource-intensive under Bun's
// node:test compatibility layer. Running all of its cases in one Bun process
// steadily leaks socket descriptors even with --max-concurrency=1. Keep the
// source file intact, but execute bounded groups of its named top-level tests
// in fresh Bun processes. Nested subtests remain attached to their parent.
function decodeTestName(raw) {
  return raw
    .replace(/\\u\{([\da-f]{1,6})\}/giu, (_match, value) => String.fromCodePoint(Number.parseInt(value, 16)))
    .replace(/\\u([\da-f]{4})/giu, (_match, value) => String.fromCharCode(Number.parseInt(value, 16)))
    .replace(/\\x([\da-f]{2})/giu, (_match, value) => String.fromCharCode(Number.parseInt(value, 16)))
    .replace(/\\([\\'"`])/gu, '$1')
    .replace(/\\n/gu, '\n')
    .replace(/\\r/gu, '\r')
    .replace(/\\t/gu, '\t');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function splitBunTestCases(source, maxTestsPerShard = 25) {
  if (!Number.isSafeInteger(maxTestsPerShard) || maxTestsPerShard < 1) {
    throw new Error('Bun test shard size must be a positive integer.');
  }
  const declarations = [];
  for (const expression of [/^test\(\s*'((?:\\.|[^'\\])*)'/gmu, /^test\(\s*"((?:\\.|[^"\\])*)"/gmu]) {
    for (const match of source.matchAll(expression)) {
      declarations.push({ index: match.index, name: decodeTestName(match[1]) });
    }
  }
  declarations.sort((left, right) => left.index - right.index);
  const names = declarations.map(({ name }) => name);
  if (names.length === 0) throw new Error('No named top-level Bun tests were found for sharding.');
  if (new Set(names).size !== names.length) {
    throw new Error('Bun test sharding requires unique top-level test names.');
  }
  const patterns = [];
  for (let offset = 0; offset < names.length; offset += maxTestsPerShard) {
    const group = names.slice(offset, offset + maxTestsPerShard);
    patterns.push(`^(?:${group.map(escapeRegExp).join('|')})$`);
  }
  return patterns;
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
