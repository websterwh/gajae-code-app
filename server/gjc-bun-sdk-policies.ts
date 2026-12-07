import { homedir } from 'node:os';
import { join } from 'node:path';

import { invalidate } from '@gajae-code/coding-agent/discovery';
import { resolveBrowserBackend } from '@gajae-code/coding-agent/browser-backend';
import type { Settings } from '@gajae-code/coding-agent/config/settings';
import type { AutomationTools } from '@gajae-code/coding-agent/sdk/session';
import type { AsideCliProbe } from '@gajae-code/coding-agent/slash-commands/helpers/aside';

import {
  GJC_EGO_BROWSER_UNAVAILABLE_INSTRUCTIONS,
  buildGjcEgoBrowserInstructions,
  GjcAsideUnavailableError,
  isEgoSupportedPlatform,
  probeEgoBrowserCli,
  type EgoBrowserCliProbe,
  type GjcBrowserBackend,
} from './gjc-browser-backend.js';
import { egoActivityToken } from './gjc-ego-activity.js';

/**
 * The one runtime setting an app session does not take from `~/.gjc`.
 *
 * Everything else - AST edit, tool discovery, MCP discovery, project-scope
 * MCP servers (`.gjc/mcp.json`) - is the user's own setting and behaves as it
 * does in the GJC CLI (owner decision 2026-09-27: the app must not narrow what
 * the CLI does). `server/gjc-mcp-autoload.bun.test.ts` pins both MCP scopes.
 */
export function refreshGjcMcpDiscovery(cwd: string, agentDir = process.env.GJC_WORKER_AGENT_DIR || process.env.GJC_CODING_AGENT_DIR || join(homedir(), '.gjc', 'agent')): void {
  // The SDK caches even absent/disabled MCP files for the lifetime of the Bun
  // worker. The web server writes these files in another process, so invalidate
  // just the two conventional registration files before opening each session.
  invalidate(join(agentDir, 'mcp.json'));
  invalidate(join(cwd, '.gjc', 'mcp.json'));
}

export function applyGjcToolSettingsPolicy(settings: Settings): void {
  // Default closed. The adapter enables this only after admitting a capable,
  // owned app view with scoped controls, persistence and a continuation limit.
  settings.override('goal.enabled', false);
}

/**
 * Turns on the runtime's adaptive compaction for app sessions unless the user
 * configured compaction themselves.
 *
 * With adaptive compaction off - the runtime's shipped default, kept for
 * backward compatibility - the only trigger is the legacy reserve threshold,
 * roughly `contextWindow - reserve` and commonly near 85% of the window. On a
 * 1M-token model that is ~850K, so an app session grows its prefix for hundreds
 * of turns and resends all of it every turn. A measured 681-turn run peaked at
 * 644K context (64% of the window), never reached the trigger, and spent $125
 * of its $141 on cache reads alone - 89% of the bill to re-read its own
 * history. The runtime's own guidance names this case: adaptive compaction
 * "targets long sessions where a 150K-230K context can otherwise be resent many
 * times before hitting the static threshold", and the values below are the
 * starting point it recommends for long, tool-heavy sessions.
 *
 * App sessions are exactly that case, and they cannot opt in for themselves:
 * the app tells them to use Settings instead of editing `~/.gjc`, and Settings
 * has no compaction control. So the app picks the default.
 *
 * `has()` is the whole point of the guard - it is true only when the value came
 * from loaded settings or an override, not from a schema default. A user who
 * did configure compaction keeps every value they set. This is a default the
 * app chooses, not a boundary it enforces, so unlike the policy above it never
 * overwrites an explicit choice.
 */
export function applyGjcCompactionPolicy(settings: Settings): void {
  if (!settings.has('compaction.enabled')) settings.override('compaction.enabled', true);
  if (!settings.has('compaction.strategy')) settings.override('compaction.strategy', 'context-full');
  if (!settings.has('compaction.adaptive.enabled')) {
    settings.override('compaction.adaptive.enabled', true);
  }
  if (!settings.has('compaction.adaptive.baseThresholdPercent')) {
    settings.override('compaction.adaptive.baseThresholdPercent', 75);
  }
  if (!settings.has('compaction.adaptive.aggression')) {
    settings.override('compaction.adaptive.aggression', 0.2);
  }
  if (!settings.has('compaction.adaptive.minThresholdPercent')) {
    settings.override('compaction.adaptive.minThresholdPercent', 50);
  }
  if (!settings.has('compaction.adaptive.turnWindow')) {
    settings.override('compaction.adaptive.turnWindow', 15);
  }
}

/** What a run resolved its browser backend to: the runtime's own descriptor, or the app-owned ego descriptor. */
export type GjcResolvedBrowserBackend = Readonly<{
  id: ReturnType<typeof resolveBrowserBackend>['id'] | 'ego';
  exposesBuiltinTool: boolean;
  /** A routing block the *app* appends to the system prompt; the runtime appends its own for Aside. */
  appInstructions?: string;
  /** Whether the probe found a runnable Ego CLI; false keeps chat alive but removes browser work. */
  egoReady?: boolean;
  /** The exact absolute path selected by the probe, for diagnostics/tests only. */
  egoCliPath?: string;
}>;

/**
 * Hands the app's browser backend choice to the runtime's own `browser.backend`
 * setting and returns what the run resolved from it.
 *
 * `builtin` explicitly selects the runtime's built-in browser mode, preventing
 * a user-level runtime Aside setting from silently changing the app selection.
 * Where the app's own WebView transport is not available (self-hosted servers,
 * a desktop browser that is not ready), the runtime's own browser tool runs
 * instead, exactly as it would in the GJC CLI. `aside` validates the runtime's CLI first, then writes its routing setting.
 * `ego` keeps the runtime on `native` so no Aside routing is injected, disables
 * the runtime's built-in browser tool outright and returns either the pinned
 * routing block or a browser-unavailable block. A missing Ego CLI never bricks
 * ordinary chat and never falls back to another browser.
 */
export function applyGjcBrowserBackend(
  settings: Pick<Settings, 'get' | 'override'>,
  requested: GjcBrowserBackend | undefined,
  probe: () => AsideCliProbe,
  probeEgo: () => EgoBrowserCliProbe = probeEgoBrowserCli,
  options: { platform?: NodeJS.Platform; appSessionId?: string } = {},
): GjcResolvedBrowserBackend {
  // An omitted backend is the app's default, not the user's runtime setting:
  // a `browser.backend` in ~/.gjc would otherwise decide how an app session
  // browses, behind the back of Settings > Automation.
  if (requested === undefined || requested === 'builtin') {
    settings.override('browser.backend', 'native');
  } else if (requested === 'aside') {
    const found = probe();
    if (!found.ok) throw new GjcAsideUnavailableError(found.searched);
    settings.override('browser.backend', 'aside');
  } else if (requested === 'ego') {
    settings.override('browser.backend', 'native');
    settings.override('browser.enabled', false);
    // Ego Lite is a macOS-only integration. Keep the session usable on
    // self-hosted Linux/other platforms, but never probe or route a CLI there.
    if (!isEgoSupportedPlatform(options.platform ?? process.platform)) {
      return {
        id: 'ego', exposesBuiltinTool: false, egoReady: false,
        appInstructions: GJC_EGO_BROWSER_UNAVAILABLE_INSTRUCTIONS,
      };
    }
    const found = probeEgo();
    if (!found.ok) {
      return {
        id: 'ego', exposesBuiltinTool: false, egoReady: false,
        appInstructions: GJC_EGO_BROWSER_UNAVAILABLE_INSTRUCTIONS,
      };
    }
    // The activity token lets the app attribute a live ego space to this
    // session; it is derived from the app session id, never stored or sent.
    const activityToken = options.appSessionId ? egoActivityToken(options.appSessionId) : undefined;
    return {
      id: 'ego', exposesBuiltinTool: false, egoReady: true, egoCliPath: found.path,
      appInstructions: buildGjcEgoBrowserInstructions(found.path, activityToken),
    };
  }
  const { id, exposesBuiltinTool } = resolveBrowserBackend(settings);
  return { id, exposesBuiltinTool };
}

/**
 * The app-owned browser transport replaces the runtime's built-in browser tool
 * only while the runtime would expose that tool itself. The SDK registers a
 * supplied automation tool unconditionally, so without this filter an Aside
 * session would still carry the app's WebView tool beside a prompt that says
 * the built-in browser is disabled.
 *
 * Computer control is never offered to a run. This server has no local desktop
 * driver, and a paired companion is reached over its own credential path, not
 * by handing the model a `computer` tool.
 */
export function selectGjcAutomationTools(
  tools: AutomationTools,
  browserBackend: Pick<GjcResolvedBrowserBackend, 'exposesBuiltinTool'>,
  builtinBrowserAvailable = false,
  computerAvailable = false,
): AutomationTools {
  const { browser, computer, ...rest } = tools;
  return {
    ...rest,
    ...(browserBackend.exposesBuiltinTool && builtinBrowserAvailable && browser ? { browser } : {}),
    // Computer control exists only through a paired companion, and only while
    // the user's own switch is on. The server resolves both per run; a client
    // cannot ask for it by sending an option.
    ...(computerAvailable && computer ? { computer } : {}),
  };
}
