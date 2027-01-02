import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';

import { createAgentSession, discoverAuthStorage } from '@gajae-code/coding-agent/sdk/session';
import type { BtwConversationScope } from '@gajae-code/coding-agent/sdk/btw';
import {
  BTW_HANDOFF_MESSAGE_TYPE,
  renderBtwHandoffMessage,
  type BtwTextExchange,
} from '@gajae-code/coding-agent/session/btw-contract';
import { ModelRegistry } from '@gajae-code/coding-agent/config/model-registry';
import { mergeModelProfiles, resolveProfileBindings } from '@gajae-code/coding-agent/config/model-profiles';
import {
  activateModelProfile,
  getProxyRoutableProviders,
  resolveProxyMode,
  resolveProxyProviderId,
  rewriteSelectorForProxy,
} from '@gajae-code/coding-agent/config/model-profile-activation';
import { resolveModelRoleValue } from '@gajae-code/coding-agent/config/model-resolver';
import { Settings } from '@gajae-code/coding-agent/config/settings';
import { AuthStorage } from '@gajae-code/coding-agent/session/auth-storage';
import { buildAccountInventorySnapshot } from '@gajae-code/coding-agent/session/account-inventory';
import { SessionDisposalIncompleteError } from '@gajae-code/coding-agent/session/agent-session';
import { parseSessionEntries, SessionManager, type SessionEntry } from '@gajae-code/coding-agent/session/session-manager';
import { MemorySessionStorage } from '@gajae-code/coding-agent/session/session-storage';
import { executeAcpBuiltinSlashCommand } from '@gajae-code/coding-agent/slash-commands/acp-builtins';
import { probeAsideCli, type AsideCliProbe } from '@gajae-code/coding-agent/slash-commands/helpers/aside';
import { initTheme, theme } from '@gajae-code/coding-agent/modes/theme/theme';
import { generateSessionTitle } from '@gajae-code/coding-agent/utils/title-generator';
import { getSupportedEfforts } from '@gajae-code/ai/model-thinking';

import { CHAT_SYSTEM_PROMPT, CHAT_TOOL_NAMES } from '../shared/conversationMode.js';
import { parseGjcGoalCommand, type GjcGoalCommand, type GjcGoalSnapshot } from '../shared/gjc-goal.js';
import type { ProviderQuotaSnapshot } from '../shared/providerQuota.js';

import { preparePromptAttachments, replayImageType } from './shared/image-attachments.js';
import { GjcBunOAuthController, type GjcBunOAuthControllerOptions, type GjcOAuthActivitySnapshot } from './gjc-bun-oauth-controller.js';
import { GJC_COPILOT_AUTO_MODEL_ID, copilotAutoModelApi, resolveCopilotAutoSelection, withCopilotAutoSession } from './shared/copilot-auto.js';
import { GJC_APP_BUILTIN_COMMAND_NAMES } from './gjc-command-surface.generated.js';
import type { GjcWorkerOAuthRuntime, GjcWorkerRuntime, GjcWorkerWriter } from './gjc-worker.js';
import type { GjcBranchedSession, GjcMovedSession, GjcWorkerActivity, JsonObject } from './gjc-worker-protocol.js';
import { GjcBunAskController } from './gjc-bun-ask-controller.js';
import { GjcCleanupUnconfirmedError, isGjcCleanupUnconfirmedError } from './gjc-cleanup-error.js';
import { isVerifiedSdkPatch, type VerifiedSdkPatch } from './gjc-runtime-manifest.js';
import { GjcDelegationExecutor, GJC_APP_DELEGATION_TOOL_NAMES, serializeGjcDelegationAutomationTools } from './gjc-delegation-executor.js';
import { createGjcPermissionProvider, type GjcPermissionProvider } from './gjc-bun-permission-gate.js';
import { forwardPromptTerminal, forwardSdkEvent, normalizeBuiltinCommandStdout, type SdkRunState } from './gjc-bun-sdk-events.js';
import { parseGjcRunPermissions, type GjcRunPermissions } from './gjc-permission-policy.js';
import { GjcModelResolutionError } from './gjc-model-resolution.js';
import { awaitProviderQuotaProbe, buildProviderQuotaInventory, buildProviderQuotaSnapshot, PROVIDER_QUOTA_PROBE_MS, type ProviderQuotaInventoryRow, type ProviderUsageReportLike } from './gjc-provider-quota.js';
import { selectModelQuotaReport } from './gjc-quota-display.js';
import {
  isGjcBrowserBackend,
  probeEgoBrowserCli,
  type EgoBrowserCliProbe,
  type GjcBrowserBackend,
} from './gjc-browser-backend.js';
import { resolveExportCommand } from './gjc-export-path.js';
import { recordProjectExport } from './gjc-project-exports.js';
import { readSessionSnapshot } from './gjc-session-state.js';
import { applyGjcBrowserBackend, applyGjcCompactionPolicy, applyGjcToolSettingsPolicy, refreshGjcMcpDiscovery, selectGjcAutomationTools } from './gjc-bun-sdk-policies.js';
import { isCompletedAssistantTail, trimUndeliverableAssistantTail } from './gjc-bun-sdk-retry.js';
import { GjcGoalSession, GJC_GOAL_MODEL_OPERATIONS, matchesGjcGoalOwner, readPersistedGjcGoal, type GjcGoalScope } from './gjc-goal-session.js';
import { installGjcGoalTool } from './gjc-goal-tool.js';
import { installGjcCliShim } from './gjc-cli-shim.js';
import {
  closeGjcAutomationSession,
  createGjcAutomationTools,
  createGjcPhoneTool,
  takeGjcAutomationBridgeTransport,
  type GjcAutomationBridgeTransport,
} from './gjc-automation-tools.js';
import { createHostControlTool } from './gjc-host-control-tools.js';
import {
  HOST_CAPABILITIES,
  isHostCapability,
  parseTargets,
  type HostControlRunPolicy,
} from './gjc-host-control-policy.js';
export { applyGjcBrowserBackend, applyGjcCompactionPolicy, applyGjcToolSettingsPolicy, selectGjcAutomationTools, type GjcResolvedBrowserBackend } from './gjc-bun-sdk-policies.js';

type Model = ReturnType<ModelRegistry['getAll']>[number];

type ExactCredentialRef =
  | { kind: 'stored'; providerId?: string; credentialId?: number }
  | { kind: 'runtime-env'; envVar: string };
type AppBashPolicy = { allowedPrefixes: string[]; restrictionProfile?: 'workflow' | 'read-only' };
export type SdkRunConfig = {
  chatMode?: boolean;
  cwd: string;
  sessionRoot: string;
  /**
   * Let the SDK pick the managed destination for a new session. Server-set and
   * only when the app root was not pinned by `GJC_LIVE_SESSION_DIR` or a caller,
   * so new transcripts land in the same store the GJC CLI lists.
   */
  managedSessionScope?: boolean;
  credential: ExactCredentialRef;
  modelId: string;
  modelProfile?: string;
  effort?: 'default' | 'inherit' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  toolNames: string[];
  spawns: string;
  bashPolicy: AppBashPolicy;
  /**
   * The browser backend the app selected for this run. `builtin` and `aside`
   * override the per-run settings clone; absence preserves the runtime's own
   * setting for internal compatibility only.
   */
  browserBackend?: GjcBrowserBackend;
  /** Trusted server-side readiness for the desktop built-in WebView. */
  builtinBrowserAvailable?: boolean;
  /**
   * Server-resolved computer use: the user's Settings switch is on and at
   * least one trusted companion is paired. Absent or false withholds the
   * `computer` tool from the run entirely.
   */
  computerAvailable?: boolean;
  /**
   * Server-resolved native host access: the env gate, the master switch and at
   * least one enabled capability. Absent means the run gets no `host` tool.
   */
  hostControl?: HostControlRunPolicy;
  /**
   * The user's Settings opt-in for the paired remote computer.
   * Server-resolved like the backend; absent or false withholds `computer`.
   */
  appSessionId?: string;
  goalUiVersion?: number;
  goalOwner?: string;
  goalCommand?: GjcGoalCommand;
  /** Image attachments the client sent with this message (`{path, name?, mimeType?}` descriptors). */
  images?: unknown;
  /**
   * One ephemeral `/btw` question. The run resumes the session only to answer
   * it; nothing is prompted into or persisted to the main transcript.
   */
  btw?: { question: string; exchanges: BtwExchange[] };
  /**
   * Completed `/btw` exchanges handed to the main session as one
   * `btw-handoff` custom message. This is a normal tool-using turn, unlike
   * `btw`, and the message is persisted and shown as a one-line marker.
   */
  btwHandoff?: BtwExchange[];
  /**
   * The project's permission policy. Absent means the app did not decide, and
   * the runtime keeps its own default (guarded tools run unprompted); present
   * means the session is switched to `prompt` mode and this policy answers.
   */
  permissions?: GjcRunPermissions;
  /**
   * Ask the runtime to retry the turn the transcript already ends on. The
   * runtime removes only the failed assistant tail and resumes the existing
   * turn, which is what GJC's `/retry` does in the CLI. Nothing is re-prompted.
   */
  retryLastTurn?: boolean;
};

/**
 * Appended to every session's system prompt: facts about the environment the
 * model runs in that its training cannot know.
 */
const GAJAE_APP_ENV_NOTE = [
  'This session runs inside Gajae Code App, which hosts the Gajae Code runtime in-process.',
  "The bundled gjc shim on PATH serves bundled workflow skills' `gjc state <skill> ...` commands; the full gjc CLI may not be installed. ~/.gjc is the same configuration the CLI reads, and the app's Settings also manage sign-in, models and permissions.",
].join(' ');

let warnedAboutGjcCliShim = false;

export type GjcAgentSessionFactory = typeof createAgentSession;
/** The runtime's title generator, narrowed to what the adapter supplies. */
export type GjcSessionTitleGenerator = (firstMessage: string, registry: ModelRegistry, settings: Settings, model: Model) => Promise<string | null>;
export type GjcBunSdkAdapterOptions = {
  /** Source-integrity receipt from bootstrap, never a complete ownership proof. */
  sdkPatch?: VerifiedSdkPatch;
  /** The worker's own agent directory; the session factory defaults to ~/.gjc/agent without it. */
  agentDir?: string;
  createSessionFactory?: GjcAgentSessionFactory;
  generateSessionTitle?: GjcSessionTitleGenerator;
  /** Shorter UI grace for embedders/tests; never extends the ten-second cap. */
  sessionTitleGraceMs?: number;
  settings?: Settings;
  loadSettings?: () => Promise<Settings>;
  executeBuiltinCommand?: typeof executeAcpBuiltinSlashCommand;
  oauth?: GjcBunOAuthControllerOptions;
  automationBridge?: GjcAutomationBridgeTransport;
  closeAutomationSession?: (appSessionId: string) => Promise<void>;
  /**
   * The runtime's own Aside CLI discovery (`probeAsideCli`), replaceable so
   * tests never depend on an Aside installation. Never runs an installer.
   */
  probeAsideCli?: () => AsideCliProbe;
  /**
   * The app's own `ego-browser` CLI discovery (`probeEgoBrowserCli`),
   * replaceable so tests never depend on an ego lite installation.
   */
  probeEgoBrowserCli?: () => EgoBrowserCliProbe;
  /** Platform seam for cross-platform browser-backend tests; production defaults to process.platform. */
  platform?: NodeJS.Platform;
};

export type GjcSdkActivitySnapshot = Readonly<{
  generation: string;
  revision: number;
  starting: number;
  running: number;
  settling: number;
  background: number;
  operations: number;
  oauth: GjcOAuthActivitySnapshot;
  /** Coverage only, NOT idle: all counts, including nested OAuth, must be zero. */
  complete: boolean;
  unknown: readonly string[];
  registry: GjcRegistryActivity;
  credentials: GjcRegistryActivity;
  settings: GjcRegistryActivity;
}>;

type GjcRegistryActivity = {
  generation: string; complete: boolean; starting: number; queued: number;
  running: number; settling: number; unknown: readonly string[];
};
type GjcRegistryLifecycle = {
  getAppLifecycleActivity(): GjcRegistryActivity;
  setAppLifecycleAdmission(closed: boolean): void;
};

/** Public patched ownership seam only; never inspect SDK private state. */
function readSdkLifecycleOwner(owner: unknown, unavailableReason: string): GjcRegistryActivity {
  const unknown = { generation: unavailableReason, complete: false,
    starting: 0, queued: 0, running: 0, settling: 0, unknown: [unavailableReason] };
  try {
    const source = owner as Partial<Pick<GjcRegistryLifecycle, 'getAppLifecycleActivity'>> | undefined;
    if (typeof source?.getAppLifecycleActivity !== 'function') return unknown;
    const value = source.getAppLifecycleActivity();
    if (!value || Object.keys(value).length !== 7 || typeof value.generation !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value.generation)
      || typeof value.complete !== 'boolean'
      || [value.starting, value.queued, value.running, value.settling].some((count) => !Number.isSafeInteger(count) || count < 0)
      || !Array.isArray(value.unknown) || value.unknown.length > 32
      || value.unknown.some((reason) => typeof reason !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(reason))) return unknown;
    return { ...value, unknown: [...value.unknown] };
  } catch { return unknown; }
}

type ActiveRun = {
  promptStarted?: boolean;
  goals?: GjcGoalSession;
  goalScope?: GjcGoalScope;
  markAborted?: () => void;
  session: {
    prompt(message: string, options?: { streamingBehavior?: 'steer' | 'followUp' }): Promise<void>;
    abort(): Promise<void>;
    dispose(): Promise<void>;
    awaitDisposeCompletion?(): Promise<void>;
    subscribe(listener: (event: unknown) => void): () => void;
    /** True while a turn is in flight. Absent on runtimes that never stream. */
    readonly isStreaming?: boolean;
    /** Maintenance can temporarily own the session without streaming. */
    readonly isCompacting?: boolean;
    createBtwConversationScope(instruction: string): BtwConversationScope;
    releaseBtwConversationScope(scope: BtwConversationScope): void;
    promptCustomMessage(message: {
      customType: string;
      content: string;
      display: boolean;
      details?: unknown;
      attribution?: 'user' | 'agent';
    }): Promise<void>;
    runEphemeralTurn(args: {
      purpose: 'btw';
      turn: { question: string; scope: BtwConversationScope };
      contextExchanges?: BtwExchange[];
      onTextDelta?: (delta: string) => void;
      signal?: AbortSignal;
    }): Promise<{ replyText: string }>;
    setSdkPermissionMode?(mode: 'prompt' | 'allow' | 'deny'): void;
    setSdkPermissionProvider?(provider: GjcPermissionProvider | undefined): void;
  };
  sessionManager: SessionManager;
  unsubscribe: () => void;
  askController: GjcBunAskController;
  state: SdkRunState;
  /** Cancels the in-flight side question without touching a durable turn. */
  btwAbort?: AbortController;
  liveBtw?: { controller: AbortController; completion: Promise<void> };
  abortState: 'idle' | 'aborting' | 'aborted';
  settling: boolean;
  appSessionId?: string;
  delegation?: GjcDelegationExecutor;
};

const FAILURE = 'GJC SDK configuration is invalid.';

/** Normal end-of-run cleanup, never invoked by restart observation/admission. */
async function disposeSdkSession(session: ActiveRun['session']): Promise<void> {
  try { await session.dispose(); }
  catch (error) {
    // SDK 0.17.6's public caller deadline does not end its teardown owner.
    // Join that exact session's retained promise while the adapter root stays
    // in settling. Real cleanup failures still poison the worker; an arbitrary
    // provider error with the same name is not permission to ignore failure.
    if (!(error instanceof SessionDisposalIncompleteError) || !session.awaitDisposeCompletion) throw error;
  }
  await session.awaitDisposeCompletion?.();
}
const MODEL_ID_EFFORT = /-(off|minimal|low|medium|high|xhigh|max)(?:-fast)?$/;
/** Well inside the worker's 30s request timeout, so a stalled AGY never blanks the catalog. */
export const AGY_CATALOG_REFRESH_MS = 8_000;
/**
 * How long a finished turn waits for its title before releasing the UI. The
 * title is a 30-token completion started with the turn, so it is normally
 * long done; a hung title request must not hold the turn's terminal frame.
 */
const SESSION_TITLE_GRACE_MS = 10_000;
/**
 * How long a `/retry` waits for an auto-compaction to hand the session back.
 * The runtime refuses a retry while it compacts, and a usage limit that empties
 * the context triggers exactly that compaction.
 */
const RETRY_COMPACTION_WAIT_MS = 60_000;
/** The runtime's own opt-out, honoured so one environment silences both the TUI and the app. */
function sessionTitlesDisabled(): boolean {
  return Boolean(process.env.GJC_NO_TITLE || process.env.PI_NO_TITLE);
}
/**
 * The runtime picks the title model itself (its `default` role, else the
 * turn's model). No sticky-credential session id or metadata resolver is
 * passed: the app selects credentials per run, not per TUI session.
 */
const runtimeSessionTitle: GjcSessionTitleGenerator = (firstMessage, registry, settings, model) =>
  generateSessionTitle(firstMessage, registry, settings, undefined, model);
const RUNTIME_CREDENTIAL_ENV_VARS = new Set([
  'GJC_RUNTIME_API_KEY',
]);

function isAppOAuthCommand(message: string): boolean {
  const commandName = /^\/([^\s]+)/.exec(message.trim())?.[1];
  return commandName === 'login' || commandName === 'logout';
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The run's host-control policy is a server snapshot, so this only has to
 * reject malformed input: unknown capabilities are dropped at normalization.
 */
function isSshRunTarget(value: unknown): value is NonNullable<HostControlRunPolicy['ssh']> {
  return object(value)
    && typeof value.host === 'string' && value.host.length > 0 && value.host.length <= 253
    && typeof value.port === 'number' && Number.isInteger(value.port) && value.port > 0 && value.port <= 65535
    && typeof value.user === 'string' && value.user.length > 0 && value.user.length <= 32
    && typeof value.hostKey === 'string' && value.hostKey.length > 0 && value.hostKey.length <= 4096
    && typeof value.privateKey === 'string' && value.privateKey.length > 0 && value.privateKey.length <= 16 * 1024;
}

function isHostControlRunPolicy(value: unknown): value is HostControlRunPolicy {
  return object(value)
    && typeof value.socketPath === 'string'
    && value.socketPath.length > 0
    && value.socketPath.length <= 4096
    && Array.isArray(value.capabilities)
    && value.capabilities.every(isHostCapability)
    && Array.isArray(value.targets)
    && value.targets.every((target) => typeof target === 'string')
    && (value.ssh === undefined || isSshRunTarget(value.ssh))
    && (value.sshWritePreauthorized === undefined || typeof value.sshWritePreauthorized === 'boolean');
}

function exactCredentialRef(value: unknown): value is ExactCredentialRef {
  if (!object(value)) return false;
  if (value.kind === 'stored') {
    return Object.keys(value).every((key) => key === 'kind' || key === 'providerId' || key === 'credentialId')
      && (value.providerId === undefined || (typeof value.providerId === 'string' && value.providerId.length > 0))
      && (value.credentialId === undefined || (typeof value.credentialId === 'number' && Number.isInteger(value.credentialId)));
  }
  return value.kind === 'runtime-env'
    && Object.keys(value).length === 2
    && typeof value.envVar === 'string'
    && RUNTIME_CREDENTIAL_ENV_VARS.has(value.envVar);
}

type BtwExchange = BtwTextExchange;

const BTW_MAX_QUESTION_BYTES = 16 * 1024;
const BTW_MAX_CONTEXT_BYTES = 64 * 1024;
const BTW_MAX_EXCHANGES = 12;

function validBtwExchanges(value: unknown, allowEmpty: boolean): value is BtwExchange[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0) || value.length > BTW_MAX_EXCHANGES) return false;
  let bytes = 0;
  for (const exchange of value) {
    if (!object(exchange) || typeof exchange.question !== 'string' || typeof exchange.answer !== 'string') return false;
    if (!exchange.question.trim()) return false;
    bytes += Buffer.byteLength(exchange.question, 'utf8') + Buffer.byteLength(exchange.answer, 'utf8');
    if (bytes > BTW_MAX_CONTEXT_BYTES) return false;
  }
  return true;
}

/** Mirrors the runtime's `btw.ask` contract; the app refuses instead of admitting bad work. */
function validBtwConfig(value: unknown): value is NonNullable<SdkRunConfig['btw']> {
  return object(value)
    && typeof value.question === 'string' && Boolean(value.question.trim())
    && Buffer.byteLength(value.question, 'utf8') <= BTW_MAX_QUESTION_BYTES
    && validBtwExchanges(value.exchanges, true);
}

function configFromOptions(value: Record<string, unknown>): SdkRunConfig {
  const candidate = value;
  if (!object(candidate)
    || typeof candidate.cwd !== 'string' || !candidate.cwd
    || typeof candidate.sessionRoot !== 'string' || !candidate.sessionRoot
    || !exactCredentialRef(candidate.credential)
    || typeof candidate.modelId !== 'string' || !candidate.modelId
    || (candidate.modelProfile !== undefined && (typeof candidate.modelProfile !== 'string' || !candidate.modelProfile))
    || (candidate.effort !== undefined && ![
      'default', 'inherit', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
    ].includes(String(candidate.effort)))
    || !Array.isArray(candidate.toolNames) || candidate.toolNames.some((name) => typeof name !== 'string' || !name)
    || typeof candidate.spawns !== 'string'
    || !object(candidate.bashPolicy) || !Array.isArray(candidate.bashPolicy.allowedPrefixes)
    || candidate.bashPolicy.allowedPrefixes.some((prefix) => typeof prefix !== 'string')
    || (candidate.bashPolicy.restrictionProfile !== undefined
      && candidate.bashPolicy.restrictionProfile !== 'workflow'
      && candidate.bashPolicy.restrictionProfile !== 'read-only')
    || (candidate.appSessionId !== undefined && (typeof candidate.appSessionId !== 'string' || !candidate.appSessionId))
    || (candidate.browserBackend !== undefined && !isGjcBrowserBackend(candidate.browserBackend))
    || (candidate.chatMode !== undefined && typeof candidate.chatMode !== 'boolean')
    || (candidate.builtinBrowserAvailable !== undefined && typeof candidate.builtinBrowserAvailable !== 'boolean')
    || (candidate.computerAvailable !== undefined && typeof candidate.computerAvailable !== 'boolean')
    || (candidate.managedSessionScope !== undefined && typeof candidate.managedSessionScope !== 'boolean')
    || (candidate.hostControl !== undefined && !isHostControlRunPolicy(candidate.hostControl))
    || (candidate.retryLastTurn !== undefined && typeof candidate.retryLastTurn !== 'boolean')
    || (candidate.btw !== undefined && !validBtwConfig(candidate.btw))
    || (candidate.btwHandoff !== undefined && !validBtwExchanges(candidate.btwHandoff, false))
    || (candidate.btw !== undefined && candidate.btwHandoff !== undefined)
  ) throw new Error(FAILURE);
  // A malformed policy block throws GjcRunPermissionsError, which keeps its
  // `invalid_permissions` code so the worker can answer with that code and the
  // app can tell the user why the run never started.
  const permissions = parseGjcRunPermissions(candidate.permissions);
  if (candidate.goalCommand !== undefined) parseGjcGoalCommand(candidate.goalCommand);
  if (candidate.goalOwner !== undefined && (typeof candidate.goalOwner !== 'string' || !candidate.goalOwner)) throw new Error(FAILURE);
  return {
    ...(candidate as unknown as SdkRunConfig),
    // The SDK resolves builtin names case-insensitively. Canonicalize before
    // selecting app replacements so TASK cannot reach its builtin executor.
    toolNames: candidate.toolNames.map((name: string) => name.toLowerCase()),
    // Only a trusted readiness report selects the app's WebView transport;
    // without it the runtime's own browser tool is used, as in the CLI.
    builtinBrowserAvailable: candidate.builtinBrowserAvailable === true,
    // Same for computer: the server decides, never the request.
    computerAvailable: candidate.computerAvailable === true,
    managedSessionScope: candidate.managedSessionScope === true,
    // Keep only the known capabilities, in their canonical order, so an
    // unexpected name cannot add a permission the Settings tab never granted.
    ...(candidate.hostControl
      ? {
        hostControl: {
          socketPath: candidate.hostControl.socketPath,
          capabilities: HOST_CAPABILITIES.filter((name) => (candidate.hostControl as HostControlRunPolicy).capabilities.includes(name)),
          targets: parseTargets(candidate.hostControl.targets),
          ...((candidate.hostControl as HostControlRunPolicy).ssh
            ? {
              ssh: {
                host: (candidate.hostControl as HostControlRunPolicy).ssh!.host,
                port: (candidate.hostControl as HostControlRunPolicy).ssh!.port,
                user: (candidate.hostControl as HostControlRunPolicy).ssh!.user,
                hostKey: (candidate.hostControl as HostControlRunPolicy).ssh!.hostKey,
                privateKey: (candidate.hostControl as HostControlRunPolicy).ssh!.privateKey,
              },
            }
            : {}),
          ...((candidate.hostControl as HostControlRunPolicy).sshWritePreauthorized === true
            ? { sshWritePreauthorized: true }
            : {}),
        },
      }
      : {}),
    ...(permissions ? { permissions } : {}),
  };
}

async function modelsForCredential(
  authStorage: AuthStorage,
  modelRegistry: ModelRegistry,
  credential: ExactCredentialRef,
): Promise<Model[]> {
  const available = modelRegistry.getAvailable();
  if (credential.kind === 'runtime-env') return available;

  const rows: Array<{ id: number; provider: string }> = authStorage.exportSnapshot().credentials;
  const eligibleProviders = new Set(
    rows
      .filter((row) => credential.providerId === undefined || row.provider === credential.providerId)
      .filter((row) => credential.credentialId === undefined || row.id === credential.credentialId)
      .map((row) => row.provider),
  );
  // A provider with no stored row can still be usable when the auth layer can
  // resolve a credential another way - a `models.yml` `apiKey`/`apiKeyEnv` pin,
  // or the env fallback. `peekApiKey` answers exactly that question without
  // resolving anything, so probing each row-less provider once keeps default
  // role resolution aligned with what the run could actually authenticate. A
  // pinned providerId/credentialId is an assertion, not a search: no probe.
  if (credential.providerId === undefined && credential.credentialId === undefined) {
    for (const provider of new Set(available.map((model) => model.provider))) {
      if (
        !eligibleProviders.has(provider)
        && (modelRegistry.isCredentiallessProvider(provider) || await authStorage.peekApiKey(provider) !== undefined)
      ) {
        eligibleProviders.add(provider);
      }
    }
  }
  return available.filter((model) => eligibleProviders.has(model.provider));
}

async function configuredDefaultModelId(
  settings: Settings,
  authStorage: AuthStorage,
  modelRegistry: ModelRegistry,
  credential: ExactCredentialRef,
  modelProfile?: string,
): Promise<string> {
  const availableModels = await modelsForCredential(authStorage, modelRegistry, credential);
  const resolveConfigured = async (selector: Parameters<typeof resolveModelRoleValue>[0]): Promise<string | undefined> => {
    const resolved = resolveModelRoleValue(selector, availableModels, {
      settings,
      modelRegistry,
    });
    return resolved.model ? `${resolved.model.provider}/${resolved.model.id}` : undefined;
  };

  const resolveProfileSelector = (profile: Parameters<typeof resolveProfileBindings>[0]): string | undefined => {
    let selector = resolveProfileBindings(profile).defaultSelector;
    if (!selector) return undefined;
    if (profile.source !== 'user') {
      try {
        const proxyProvider = resolveProxyProviderId(settings);
        if (proxyProvider) {
          const proxyMode = resolveProxyMode(settings);
          const directlyAuthenticated = new Set(
            availableModels.map((m) => m.provider).filter((p) => p !== proxyProvider),
          );
          const routableProviders = getProxyRoutableProviders(profile);
          selector = rewriteSelectorForProxy(
            selector,
            proxyProvider,
            proxyMode,
            availableModels,
            directlyAuthenticated,
            routableProviders,
          );
        }
      } catch {
        // Fall back to original selector if proxy rewrite fails
      }
    }
    return selector;
  };

  if (modelProfile) {
    const profile = modelRegistry.getModelProfile(modelProfile) ?? mergeModelProfiles().get(modelProfile);
    const selector = profile && resolveProfileSelector(profile);
    const resolved = await resolveConfigured(selector);
    if (!resolved) throw new GjcModelResolutionError();
    return resolved;
  }
  const roleValue = settings.getModelRole('default');
  const roleModelId = await resolveConfigured(roleValue);
  if (roleModelId) return roleModelId;

  const profileName = settings.get('modelProfile.default');
  if (typeof profileName !== 'string' || !profileName) throw new GjcModelResolutionError();

  // ModelRegistry loads models.yml user profiles and merges them with builtins.
  const profile = modelRegistry.getModelProfile(profileName) ?? mergeModelProfiles().get(profileName);
  const selector = profile && resolveProfileSelector(profile);
  const resolved = await resolveConfigured(selector);
  if (!resolved) throw new GjcModelResolutionError();
  return resolved;
}

/**
 * The `default` role resolves against the registry's available models, and a
 * warm worker's registry can lose models between runs: after a turn, the
 * runtime's catalog refresh replaces a preset-registered provider's models
 * with the one it discovered, and the role's model is no longer there until
 * the next `refresh()` restores it. Every `session.start` with the app default
 * after that failed with `model_unresolved` while an explicit model id, which
 * already refreshes on a miss, kept working. Same remedy here.
 */
async function configuredDefaultModelIdWithRefresh(
  settings: Settings,
  authStorage: AuthStorage,
  modelRegistry: ModelRegistry,
  credential: ExactCredentialRef,
  modelProfile?: string,
): Promise<string> {
  try {
    return await configuredDefaultModelId(settings, authStorage, modelRegistry, credential, modelProfile);
  } catch (error) {
    if (!(error instanceof GjcModelResolutionError)) throw error;
    await modelRegistry.refresh();
    return configuredDefaultModelId(settings, authStorage, modelRegistry, credential, modelProfile);
  }
}

function modelFor(registry: ModelRegistry, modelId: string): Model {
  const all = registry.getAll();
  // Provider-qualified form wins: a gateway model whose bare id happens to look
  // like "provider/id" must not shadow the provider-qualified reference.
  const qualified = all.filter((model) => `${model.provider}/${model.id}` === modelId);
  const matches = qualified.length > 0 ? qualified : all.filter((model) => model.id === modelId);
  if (matches.length !== 1) throw new Error(FAILURE);
  return matches[0];
}

async function modelForWithRefresh(registry: ModelRegistry, modelId: string): Promise<Model> {
  try {
    return modelFor(registry, modelId);
  } catch {
    // A long-lived worker may not have seen newly available models yet.
    await registry.refresh();
    return modelFor(registry, modelId);
  }
}

async function credentialFor(
  authStorage: AuthStorage,
  credential: ExactCredentialRef,
  model: ReturnType<ModelRegistry['getAll']>[number],
  modelRegistry: ModelRegistry,
): Promise<{ credentialSelector?: { provider: string; selector: { kind: 'id'; value: string }; raw: string }; credential?: { kind: 'stored'; providerId: string; credentialId: number }; dispose(): void }> {
  if (credential.kind === 'stored') {
    // The provider is derived deterministically from the pinned model; an
    // explicit providerId is an assertion that must agree with it.
    if (credential.providerId !== undefined && credential.providerId !== model.provider) throw new Error(FAILURE);
    const snapshotRows: Array<{ id: number; provider: string }> = authStorage.exportSnapshot().credentials;
    const rows = snapshotRows
      .filter((row) => row.provider === model.provider)
      .sort((left, right) => left.id - right.id);
    if (rows.length === 0) {
      // No stored row to pin. The runtime still authenticates the provider
      // itself when no selector is installed - a `models.yml` `apiKey`/
      // `apiKeyEnv` pin or the env fallback, which is how the CLI runs these
      // providers. When nothing resolves either, name the model problem
      // instead of failing as a generic worker error.
      if (
        !modelRegistry.isCredentiallessProvider(model.provider)
        && await authStorage.peekApiKey(model.provider) === undefined
      ) throw new GjcModelResolutionError();
      return { dispose() {} };
    }
    // Without an explicit row the runtime selects the account itself, exactly
    // as the CLI does: it honours `gjc accounts pin`, skips accounts its
    // routing has ruled out and rotates to another account on a usage limit.
    // A selector would disable all three - pinning the lowest row id sent
    // every run to an account the CLI never picks. The row it chose is
    // reported after the prompt (`sessionCredential`).
    if (credential.credentialId === undefined) return { dispose() {} };
    // An explicit credentialId pins that row, which also blocks the env-var
    // fallback and usage-limit rotation.
    const row = rows.find((candidate) => candidate.id === credential.credentialId);
    if (!row) throw new Error(FAILURE);
    return {
      credentialSelector: {
        provider: model.provider,
        selector: { kind: 'id', value: String(row.id) },
        raw: `id:${row.id}`,
      },
      credential: { kind: 'stored', providerId: model.provider, credentialId: row.id },
      dispose() {},
    };
  }

  const apiKey = process.env[credential.envVar];
  if (!apiKey) throw new Error(FAILURE);
  authStorage.setRuntimeApiKey(model.provider, apiKey);
  return {
    dispose: () => authStorage.removeRuntimeApiKey(model.provider),
  };
}

async function resolveCopilotAutoModel(
  authStorage: AuthStorage,
  modelRegistry: ModelRegistry,
  credential: ExactCredentialRef,
  prompt: string,
  hasImage: boolean,
): Promise<Model> {
  const representative = modelRegistry.getAvailable().find((model) => model.provider === 'github-copilot');
  if (!representative) throw new GjcModelResolutionError();

  // Route with the same account the run would use. `credentialFor` owns the
  // stored-row pin and the runtime-env fallback; disposing it after routing
  // lets the regular session path resolve the selected model itself.
  const autoCredential = await credentialFor(authStorage, credential, representative, modelRegistry);
  try {
    const apiKey = await modelRegistry.getApiKey(
      representative,
      undefined,
      autoCredential.credentialSelector
        ? { credentialSelector: autoCredential.credentialSelector.selector }
        : {},
    );
    if (!apiKey) throw new GjcModelResolutionError();

    const selection = await resolveCopilotAutoSelection({
      apiKey,
      prompt,
      hasImage,
      baseUrl: representative.baseUrl,
    });
    const selector = selection.modelId.startsWith('github-copilot/')
      ? selection.modelId
      : `github-copilot/${selection.modelId}`;
    const model = await modelForWithRefresh(modelRegistry, selector);
    const routedModel: Model = copilotAutoModelApi(selection) === 'openai-responses'
      && model.api === 'openai-completions'
      ? { ...model, api: 'openai-responses' }
      : model;
    return withCopilotAutoSession(routedModel, selection);
  } finally {
    autoCredential.dispose();
  }
}

// SessionInfo extends a relocated, extensionless SessionMetadata declaration
// in newer SDKs. Validate the actual stable fields at the boundary rather
// than assuming the inherited declaration resolves under NodeNext.
function hasSessionLocation(value: unknown): value is { id: string; path: string } {
  return typeof value === 'object' && value !== null && 'id' in value && 'path' in value
    && typeof value.id === 'string' && typeof value.path === 'string';
}

async function resumeManager(providerSessionId: string, sessionRoot: string): Promise<SessionManager> {
  const matches = (await SessionManager.list('', sessionRoot) as readonly unknown[])
    .filter(hasSessionLocation).filter((session) => session.id === providerSessionId);
  if (matches.length !== 1) throw new Error(FAILURE);
  const manager = await SessionManager.open(matches[0].path, sessionRoot);
  if (manager.getSessionId() !== providerSessionId) throw new Error(FAILURE);
  return manager;
}

/** In-process, serial-only SDK runtime. AuthStorage and ModelRegistry are app-owned singleton inputs. */
export class GjcBunSdkAdapter implements GjcWorkerRuntime {
  readonly #generation = randomUUID();
  #revision = 0;
  #operations = 0;
  #backgroundTitles = 0;
  #admissionClosed = false;
  #sdkBackgroundOwnershipUnproven = false;
  readonly #sdkSessionOwners = new Set<ActiveRun['session']>();
  readonly #sdkCoverageFailures = new Set<string>();
  #baseSettings?: Settings;
  #cleanupFailure?: GjcCleanupUnconfirmedError;

  getGeneration(): string {
    // Hash the component generations so adding another real owner cannot exceed
    // the protocol's bounded identifier size during a long-running worker.
    return createHash('sha256').update(JSON.stringify([
      this.#generation, this.#revision, this.oauth.getGeneration(), this.#registryActivity().generation,
      this.#credentialActivity().generation, this.#settingsActivity().generation,
      [...this.#sdkSessionOwners].map((session) => readSdkLifecycleOwner(session, 'sdk_background_ownership_unproven').generation),
    ])).digest('hex');
  }

  setAdmissionFence(closed: boolean): void {
    if (this.#admissionClosed === closed) return;
    this.#admissionClosed = closed;
    this.#revision += 1;
    const registry = this.modelRegistry as ModelRegistry & Partial<GjcRegistryLifecycle>;
    registry.setAppLifecycleAdmission?.(closed);
  }

  #registryActivity(): GjcRegistryActivity {
    const registry = this.modelRegistry as ModelRegistry & Partial<GjcRegistryLifecycle>;
    return readSdkLifecycleOwner(typeof registry.setAppLifecycleAdmission === 'function' ? registry : undefined,
      'sdk_registry_ownership_unproven');
  }
  #credentialActivity(): GjcRegistryActivity { return readSdkLifecycleOwner(this.authStorage, 'sdk_auth_ownership_unproven'); }
  #settingsActivity(): GjcRegistryActivity { return readSdkLifecycleOwner(this.#baseSettings, 'sdk_settings_ownership_unproven'); }

  #assertAdmission(): void {
    this.#assertHealthy();
    if (this.#admissionClosed) throw Object.assign(new Error('Worker admission is fenced.'), { code: 'worker_admission_fenced' });
  }

  /** No credential access, teardown, SDK diagnostic polling or new work. */
  observeActivity(): GjcWorkerActivity {
    const value = this.snapshotActivity();
    return {
      generation: value.generation,
      complete: value.complete,
      starting: value.starting + value.oauth.starting + value.registry.starting + value.credentials.starting + value.settings.starting,
      queued: value.registry.queued + value.credentials.queued + value.settings.queued,
      running: value.running + value.oauth.running + value.registry.running + value.credentials.running + value.settings.running,
      settling: value.settling + value.operations + value.oauth.settling + value.background + value.registry.settling + value.credentials.settling + value.settings.settling,
      approvals: value.oauth.approvals,
      retained: 0,
      unknown: [...value.unknown],
    };
  }

  /** Fixed-size, credential-free observation. Never polls or disposes the SDK. */
  snapshotActivity(): GjcSdkActivitySnapshot {
    const oauth = this.oauth.snapshotActivity();
    const registry = this.#registryActivity();
    const credentials = this.#credentialActivity();
    const settings = this.#settingsActivity();
    let starting = 0;
    let running = 0;
    let settling = 0;
    for (const runId of this.#starting.keys()) if (!this.#runs.has(runId)) starting += 1;
    for (const run of this.#runs.values()) {
      if (run.settling) settling += 1;
      else running += 1;
    }
    running += this.#liveBtwRuns.size;
    const unknown: GjcSdkActivitySnapshot['unknown'][number][] = [];
    if (this.#sdkBackgroundOwnershipUnproven) unknown.push('sdk_background_ownership_unproven');
    if (this.#cleanupFailure) unknown.push('sdk_cleanup_unconfirmed');
    unknown.push(...this.#sdkCoverageFailures);
    const activeSessions = new Set([...this.#runs.values()].map((run) => run.session));
    for (const session of this.#sdkSessionOwners) {
      const activity = readSdkLifecycleOwner(session, 'sdk_background_ownership_unproven');
      // An active run already owns its entire subtree until retained disposal.
      // A returned session not (or no longer) covered by a run still counts.
      if (!activeSessions.has(session)) {
        starting += activity.starting;
        running += activity.running;
        settling += activity.queued + activity.settling;
      }
      unknown.push(...activity.unknown);
      if (!activity.complete && !activity.unknown.length) unknown.push('sdk_background_ownership_unproven');
    }
    // Ordinary diagnostics describe coverage. A worker admission proof, unlike
    // those diagnostics, requires the registry's own producer fence to be shut.
    unknown.push(...registry.unknown.filter((reason) => this.#admissionClosed || reason !== 'model_registry_admission_open'));
    if (!registry.complete && registry.unknown.length === 0) unknown.push('sdk_registry_ownership_unproven');
    for (const [value, reason] of [[credentials, 'sdk_auth_ownership_unproven'], [settings, 'sdk_settings_ownership_unproven']] as const) {
      unknown.push(...value.unknown);
      if (!value.complete && !value.unknown.length) unknown.push(reason);
    }
    return {
      generation: this.getGeneration(), revision: this.#revision + oauth.revision,
      starting, running, settling, background: this.#backgroundTitles, operations: this.#operations,
      oauth, registry, credentials, settings, complete: unknown.length === 0, unknown: [...new Set(unknown)],
    };
  }

  async #withOperation<T>(operation: () => Promise<T>): Promise<T> {
    this.#operations += 1;
    this.#revision += 1;
    try { return await operation(); }
    finally {
      this.#operations -= 1;
      this.#revision += 1;
    }
  }

  async #withTitleTask(operation: () => Promise<void>): Promise<void> {
    // Reserve synchronously, including before an injected generator can throw.
    // The lifetime includes setSessionName persistence and the title callback.
    this.#backgroundTitles += 1;
    this.#revision += 1;
    try { await operation(); }
    catch { /* A title failure does not fail the user's turn. */ }
    finally {
      this.#backgroundTitles -= 1;
      this.#revision += 1;
    }
  }

  #assertHealthy(): void {
    if (this.#cleanupFailure) throw this.#cleanupFailure;
  }

  #poison(): GjcCleanupUnconfirmedError {
    if (this.#cleanupFailure) return this.#cleanupFailure;
    const failure = this.#cleanupFailure = new GjcCleanupUnconfirmedError();
    this.#revision += 1;
    // Fence every session in this shared runtime immediately. These are only
    // best-effort aborts; the Node supervisor must prove whole-worker reaping.
    for (const starting of this.#starting.values()) starting.abortRequested = true;
    for (const side of this.#liveBtwRuns.values()) side.controller.abort();
    for (const run of this.#runs.values()) {
      run.abortState = 'aborting';
      run.state.abortPending = true;
      for (const stop of [
        () => run.goals?.fenceMutations(),
        () => run.askController.dispose(),
        () => run.delegation?.dispose(),
        () => run.session.abort(),
      ]) {
        try { void Promise.resolve(stop()).catch(() => {}); }
        catch { /* The fatal fault already requires OS-level termination. */ }
      }
    }
    return failure;
  }
  readonly #runs = new Map<string, ActiveRun>();
  readonly #liveBtwRuns = new Map<string, { controller: AbortController; completion: Promise<void> }>();
  /** Accepted roots through settlement; pre-session aborts still reach them here. */
  readonly #starting = new Map<string, { abortRequested: boolean; recoverPrompt: () => void }>();
  /**
   * One provider session cannot run two turns at once. A retry pressed while
   * the stopped turn is still tearing down used to construct a second session
   * for the same endpoint and fail with "endpoint id is already held"; queuing
   * the new turn behind the finishing one lets it start instead.
   */
  readonly #sessionTurns = new Map<string, Promise<void>>();
  readonly oauth: GjcWorkerOAuthRuntime & Pick<GjcBunOAuthController, 'snapshotActivity' | 'getGeneration'>;

  constructor(
    private readonly authStorage: AuthStorage,
    private readonly modelRegistry: ModelRegistry,
    private readonly options: GjcBunSdkAdapterOptions = {},
  ) {
    if (modelRegistry.authStorage !== authStorage) throw new Error(FAILURE);
    if (options.sdkPatch !== undefined && !isVerifiedSdkPatch(options.sdkPatch)) throw new Error(FAILURE);
    this.#baseSettings = options.settings;
    const oauth = new GjcBunOAuthController(authStorage, modelRegistry, options.oauth);
    this.oauth = {
      providers: () => oauth.providers(),
      status: () => oauth.status(),
      start: (providerId) => { this.#assertAdmission(); return oauth.start(providerId); },
      submit: (attemptId, value) => oauth.submit(attemptId, value),
      cancel: (attemptId) => oauth.cancel(attemptId),
      logout: (providerId) => { this.#assertAdmission(); return this.#withOperation(() => oauth.logout(providerId)); },
      subscribe: (listener) => oauth.subscribe(listener),
      close: () => oauth.close(),
      snapshotActivity: () => oauth.snapshotActivity(),
      getGeneration: () => oauth.getGeneration(),
    };
  }

  async modelCatalog() {
    this.#assertAdmission();
    return this.#withOperation(() => this.#modelCatalog());
  }

  // The native AGY CLI can stall during online discovery. Waiting on it used to
  // hold the whole catalog past the worker's 30s request timeout, and the
  // picker then got no model list at all. Give it a bounded window, keep one
  // discovery in flight, and let a slow one finish behind the answer.
  #agyRefresh: Promise<void> | undefined;

  async #refreshAgyCatalog(): Promise<void> {
    this.#agyRefresh ??= this.modelRegistry.refreshProvider('agy', 'online')
      .catch(() => undefined)
      .finally(() => { this.#agyRefresh = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.#agyRefresh,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, AGY_CATALOG_REFRESH_MS); }),
    ]).finally(() => clearTimeout(timer));
  }

  async #modelCatalog() {
    // OAuth-backed providers such as Google Antigravity discover their models
    // after credentials are loaded. Refresh before filtering so the picker
    // reflects a CLI login made after this worker started.
    await this.authStorage.reload();
    await this.modelRegistry.refresh();
    // Native AGY's account-side model catalog can rotate independently of
    // local credentials (e.g. Argon to Hydrogen). The default SDK refresh
    // reuses discovery cache, even for the app's explicit catalog reload.
    // Only AGY needs a forced online refresh here; leave other providers on
    // their usual cache policy.
    if (process.env.GJC_AGY_CLI_PATH || this.modelRegistry.getAll().some(model => model.provider === 'agy')) {
      await this.#refreshAgyCatalog();
    }
    const seen = new Set<string>();
    const models = [];
    const candidates = await modelsForCredential(this.authStorage, this.modelRegistry, { kind: 'stored' });
    // Router rows need not appear in discovery's concrete-model list.
    // Keep the registered router for each usable provider, including custom
    // OpenRouter aliases such as openrouter-free. Never manufacture a model,
    // expose an unauthenticated provider, or route an alias through another key.
    const usableProviders = new Set(candidates.map(model => model.provider));
    const candidateSelectors = new Set(candidates.map(model => `${model.provider}/${model.id}`));
    for (const router of this.modelRegistry.getAll()) {
      const selector = `${router.provider}/${router.id}`;
      if (router.id !== 'openrouter/free' || !usableProviders.has(router.provider) || candidateSelectors.has(selector)) continue;
      candidates.push(router);
      candidateSelectors.add(selector);
    }

    for (const model of candidates) {
      const value = `${model.provider}/${model.id}`;
      if (seen.has(value)) continue;
      seen.add(value);
      let efforts: readonly string[] = [];
      if (model.reasoning) {
        efforts = getSupportedEfforts(model);
      }
      const defaultEffort = MODEL_ID_EFFORT.exec(model.id)?.[1];
      const canonicalId = this.modelRegistry.getCanonicalId(model);
      models.push({
        value,
        label: model.name || model.id,
        group: model.provider,
        ...(typeof model.contextWindow === 'number' && Number.isFinite(model.contextWindow) && model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
        ...(canonicalId ? { canonicalId } : {}),
        effort: {
          ...(defaultEffort ? { default: defaultEffort } : {}),
          values: efforts.map((effort) => ({ value: effort })),
        },
      });
    }
    return { models };
  }

  /**
   * Normalized provider quota for the app's ambient status surfaces.
   *
   * Reads the same structured source `/usage` reads — the runtime's account
   * inventory over `AuthStorage`'s `UsageReport` cache — and refreshes it
   * through `AuthStorage.fetchUsageReports`, which already owns the
   * per-credential TTL, the last-good retention and the in-flight coalescing.
   * `/usage` keeps its own cache-only contract and is untouched.
   *
   * Only the normalized DTO leaves this method. Credentials, tokens, account
   * identities and raw provider responses stay inside the worker.
   */
  async providerQuota(refresh = false, model?: string, scope?: { inventory?: boolean; provider?: string }): Promise<JsonObject> {
    this.#assertAdmission();
    if (model || scope) return this.#withOperation(() => this.#providerQuota(refresh, model, scope));
    // Coalesce explicit refreshes too, but never let a passive cache read
    // consume a manual request. Serialize the live check behind any poll.
    const inFlight = this.#providerQuotaInFlight;
    if (inFlight) {
      if (!refresh || inFlight.refresh) return inFlight.promise;
      await inFlight.promise.catch(() => {});
      return this.providerQuota(true);
    }
    const request = this.#withOperation(() => this.#providerQuota(refresh)).finally(() => {
      if (this.#providerQuotaInFlight?.promise === request) this.#providerQuotaInFlight = undefined;
    });
    this.#providerQuotaInFlight = { promise: request, refresh };
    return request;
  }

  #providerQuotaInFlight: { promise: Promise<JsonObject>; refresh: boolean } | undefined;

  // Keep SDK operations owned and deduplicated even after the display deadline.
  // A timeout is not cancellation, and must not make desktop restart look idle.
  #quotaProbes = new Map<string, Promise<unknown>>();

  async #quotaProbe<T>(provider: string, phase: 'check' | 'usage', deadline: number, operation: () => Promise<T>): Promise<T> {
    const key = `${phase}:${provider}`;
    let work = this.#quotaProbes.get(key) as Promise<T> | undefined;
    if (!work) {
      const request = this.#withOperation(operation).finally(() => {
        if (this.#quotaProbes.get(key) === request) this.#quotaProbes.delete(key);
      });
      this.#quotaProbes.set(key, request);
      work = request;
    }
    try {
      return await awaitProviderQuotaProbe(work, Math.max(0, deadline - Date.now()));
    } catch (error) {
      const safeProvider = /^[a-zA-Z0-9_.-]{1,64}$/u.test(provider) ? provider : 'custom';
      console.warn(`GJC provider quota probe failed: ${safeProvider} (${phase})`);
      throw error;
    }
  }

  async #providerQuota(refresh: boolean, model?: string, scope?: { inventory?: boolean; provider?: string }): Promise<JsonObject> {
    // The SDK's Bun source types are not fully resolved by the Node build.
    const displayReport = (raw: ProviderUsageReportLike): ProviderUsageReportLike =>
      model ? selectModelQuotaReport(raw, model) : raw;
    const inventory = () => buildAccountInventorySnapshot({
      authStorage: this.authStorage,
      modelRegistry: this.modelRegistry,
    });
    // The legacy OAuth 'google-antigravity' quota has been fully superseded by
    // the native 'agy' ACP provider; never surface its credential or usage in
    // the app's quota snapshot or inventory, even if the SDK still retains the
    // credential for compatibility.
    const dropLegacyAntigravity = (rows: readonly ProviderQuotaInventoryRow[]) => rows.filter(row => row.provider !== 'google-antigravity');
    let snapshot = inventory();
    if (scope?.inventory) return buildProviderQuotaInventory(dropLegacyAntigravity(snapshot.rows as readonly ProviderQuotaInventoryRow[])) as unknown as JsonObject;
    const matches = (row: { provider: string }) => row.provider !== 'google-antigravity' && (!scope?.provider || row.provider === scope.provider) && (!model || model.startsWith(`${row.provider}/`));
    const deadline = Date.now() + PROVIDER_QUOTA_PROBE_MS;
    const baseUrlResolver = (provider: string) => this.modelRegistry.getProviderBaseUrl(provider);
    const checked = new Map<string, { reports: readonly ProviderUsageReportLike[]; failed: boolean }>();
    if (refresh) {
      // checkCredentials performs a real usage probe and records the fresh
      // report/health in the SDK cache; fetchUsageReports alone honors its TTL.
      // Do not clear credentials, refresh tokens unconditionally or reset rate
      // limit state. The SDK handles expired OAuth and per-request timeouts.
      const providers = [...new Set(snapshot.rows.filter((row) => !row.disabled && matches(row)).map((row) => row.provider))];
      await Promise.all(providers.map(async (provider) => {
        try {
          const check = () => this.authStorage.checkCredentials({ provider, baseUrlResolver });
          const results: Array<{ ok: boolean | null; report?: ProviderUsageReportLike }> = await (model
            ? check()
            : this.#quotaProbe(provider, 'check', deadline, check));
          const reports = results.flatMap((result) => result.ok === true && result.report ? [result.report] : []);
          checked.set(provider, { reports, failed: reports.length === 0 && results.some((result) => result.ok === false) });
        } catch {
          checked.set(provider, { reports: [], failed: true });
        }
      }));
      snapshot = inventory();
    }
    // Every optional field is emitted by conditional spread, so the snapshot
    // holds no `undefined` member and is genuinely JSON; only its static type
    // carries the optionality the protocol's JsonObject cannot express.
    const quota: ProviderQuotaSnapshot = await buildProviderQuotaSnapshot({
      rows: (snapshot.rows as readonly ProviderQuotaInventoryRow[]).filter(matches).map(row => row.usage ? { ...row, usage: { ...row.usage, report: displayReport(row.usage.report) } } : row),
      fetchProviderUsage: async (provider) => {
        const result = checked.get(provider);
        if (result?.failed) throw new Error('Provider usage check failed.');
        if (result && result.reports.length > 0) return result.reports.map(displayReport);
        const fetchUsage = () => this.authStorage.fetchUsageReports({
          provider,
          baseUrlResolver,
          // Provider and account labels must not reach the worker's log sink on
          // behalf of a passive status widget.
          logDetails: false,
        });
        const reports = await (model
          ? fetchUsage()
          : this.#quotaProbe(provider, 'usage', deadline, fetchUsage)) as readonly ProviderUsageReportLike[] | null;
        return reports?.map(displayReport) ?? null;
      },
    });
    return quota as unknown as JsonObject;
  }

  spawnGjc(message: string, options: Record<string, unknown>, writer: GjcWorkerWriter): Promise<void> & { abortHandle?: string; processId?: number } {
    this.#assertAdmission();
    if (isAppOAuthCommand(message)) throw new Error(FAILURE);
    const runId = typeof options.runHandle === 'string' && options.runHandle ? options.runHandle : '';
    const config = configFromOptions(options);
    if (!runId || this.#runs.has(runId) || this.#starting.has(runId)) throw new Error(FAILURE);
    this.#starting.set(runId, { abortRequested: false, recoverPrompt: () => writer.send({ kind: 'status', text: 'prompt_not_started' }) });
    this.#revision += 1;
    const guardedWriter: GjcWorkerWriter = {
      send: (value) => { if (!this.#cleanupFailure) writer.send(value); },
      ...(writer.setSessionId ? { setSessionId: (id: string) => { if (!this.#cleanupFailure) writer.setSessionId!(id); } } : {}),
      ...(writer.setCredential ? { setCredential: (credential: Parameters<NonNullable<GjcWorkerWriter['setCredential']>>[0]) => {
        if (!this.#cleanupFailure) writer.setCredential!(credential);
      } } : {}),
      ...(writer.setModel ? { setModel: (model: string) => { if (!this.#cleanupFailure) writer.setModel!(model); } } : {}),
      ...(writer.setAborted ? { setAborted: () => { if (!this.#cleanupFailure) writer.setAborted!(); } } : {}),
    };
    // Resumed sessions are named up front, so a second turn for the same
    // conversation can wait for the first to finish its physical teardown.
    const sessionKey = typeof options.sessionId === 'string' && options.sessionId ? options.sessionId : null;
    const previousTurn = sessionKey ? this.#sessionTurns.get(sessionKey) : undefined;
    let releaseTurn: (() => void) | undefined;
    const turnGate = sessionKey ? new Promise<void>((resolve) => { releaseTurn = resolve; }) : undefined;
    if (sessionKey && turnGate) this.#sessionTurns.set(sessionKey, turnGate);
    const task = (async () => {
      if (previousTurn) await previousTurn.catch(() => undefined);
      return this.#run(runId, message, options, config, guardedWriter);
    })().finally(() => {
      releaseTurn?.();
      if (sessionKey && turnGate && this.#sessionTurns.get(sessionKey) === turnGate) this.#sessionTurns.delete(sessionKey);
      this.#starting.delete(runId);
      this.#revision += 1;
    });
    return Object.assign(task, { abortHandle: runId });
  }

  /**
   * Delivers a message into the turn that is already running.
   *
   * The SDK's own `prompt()` routes a call made while streaming into the
   * session's steering queue, so the running turn picks the message up instead
   * of a second turn being started behind it. That is the whole feature: the
   * live session object is already held here for the duration of the run,
   * which is the same handle `abortGjcSession` uses.
   *
   * Refuses when the run is not streaming. Prompting a settled session would
   * silently start a fresh turn under a run id whose terminal event the client
   * has already seen, so the caller queues the message instead.
   */
  spawnLiveBtw(parentRunId: string, runId: string, config: unknown, writer: GjcWorkerWriter): Promise<void> & { abortHandle: string } {
    this.#assertAdmission();
    const parent = this.#runs.get(parentRunId);
    if (!parent || parent.settling || parent.abortState !== 'idle' || parent.btwAbort || parent.liveBtw
      || this.#liveBtwRuns.has(runId) || !validBtwConfig(config)) throw new Error('Side chat is unavailable or already answering.');
    const controller = new AbortController();
    const scope = parent.session.createBtwConversationScope(
      'Answer the side question using the conversation as read-only context. Do not use tools or modify the main conversation.',
    );
    const side = { controller, completion: Promise.resolve() };
    parent.liveBtw = side;
    this.#liveBtwRuns.set(runId, side);
    this.#revision += 1;
    side.completion = Promise.resolve().then(async () => {
      try {
        const { replyText } = await parent.session.runEphemeralTurn({
          purpose: 'btw', turn: { question: config.question, scope },
          contextExchanges: config.exchanges,
          onTextDelta: (delta) => { if (!controller.signal.aborted && !this.#cleanupFailure) writer.send({ kind: 'stream_delta', content: delta }); },
          signal: controller.signal,
        });
        if (!controller.signal.aborted && !this.#cleanupFailure) writer.send({ kind: 'stream_end', content: replyText });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        try { parent.session.releaseBtwConversationScope(scope); }
        finally {
          if (parent.liveBtw === side) delete parent.liveBtw;
          this.#liveBtwRuns.delete(runId);
          this.#revision += 1;
        }
      }
    });
    return Object.assign(side.completion, { abortHandle: runId });
  }

  async steerGjcSession(runHandle: string, message: string): Promise<boolean> {
    this.#assertHealthy();
    return this.#withOperation(() => this.#steerGjcSession(runHandle, message));
  }

  async #steerGjcSession(runHandle: string, message: string): Promise<boolean> {
    const run = this.#runs.get(runHandle);
    if (!run || run.abortState !== 'idle' || run.settling || run.btwAbort) return false;
    const text = message.trim();
    if (!text) return false;

    // Auto-compaction temporarily owns the SDK session and can report
    // isStreaming=false even though the app's run is still live. Retain the
    // request until maintenance releases it and the SDK continuation streams.
    // Never launch a fresh prompt into an idle/settling run. If maintenance
    // ends the turn instead, the existing negative acknowledgement preserves
    // the draft for the next turn.
    if (run.session.isCompacting) {
      do {
        await new Promise<void>(resolve => setTimeout(resolve, 20));
        if (this.#runs.get(runHandle) !== run || run.abortState !== 'idle' || run.settling || run.btwAbort) return false;
      } while (run.session.isCompacting || run.session.isStreaming !== true);
    }
    // An unknown streaming state is not permission to start a new prompt.
    if (run.session.isStreaming !== true) return false;

    // The SDK refuses a bare prompt() on a busy agent (AgentBusyError) and
    // requires the caller to say which queue the message belongs in. 'steer' is
    // the one the running turn consumes at its next tool or turn boundary.
    await run.session.prompt(text, { streamingBehavior: 'steer' });
    return true;
  }

  /**
   * Native whole-session fork. The manager is opened exactly as a resume opens
   * it, then `fork()` publishes the successor file; the new id is read back
   * from that file instead of being synthesised here.
   */
  async forkGjcSession(providerSessionId: string, sessionRoot: string): Promise<GjcBranchedSession> {
    this.#assertHealthy();
    return this.#withOperation(async () => {
      const manager = await resumeManager(providerSessionId, sessionRoot);
      const forked = await manager.fork();
      if (!forked) throw new Error(FAILURE);
      return this.#branchedSession(forked.newSessionFile, sessionRoot);
    });
  }

  /** Resume before the selected prompt, which the composer restores as a draft. */
  async branchGjcSession(providerSessionId: string, entryId: string, sessionRoot: string): Promise<GjcBranchedSession> {
    this.#assertHealthy();
    return this.#withOperation(async () => {
      const manager = await resumeManager(providerSessionId, sessionRoot);
      try {
        const prompt = manager.getEntry(entryId);
        if (prompt?.type !== 'message' || prompt.message.role !== 'user') throw new Error(FAILURE);
        // The SDK includes its leaf. Copying the prompt would put it in the
        // model context twice after the user edits and sends the draft.
        if (prompt.parentId) {
          const transcriptPath = manager.createBranchedSession(prompt.parentId);
          if (!transcriptPath) throw new Error(FAILURE);
          return { sessionId: manager.getSessionId(), transcriptPath };
        }
        const parentSession = manager.getSessionFile();
        if (!parentSession) throw new Error(FAILURE);
        const transcriptPath = await manager.newSession({ parentSession });
        if (!transcriptPath) throw new Error(FAILURE);
        await manager.ensureOnDisk();
        return { sessionId: manager.getSessionId(), transcriptPath };
      } finally {
        await manager.closeStrict();
      }
    });
  }

  /**
   * `/move` for a web session. The session is opened exactly as a resume opens
   * it, then the runtime's `moveTo` relocates the transcript and artifacts and
   * rewrites the header. A transcript written before the app adopted the CLI's
   * managed store still lives under the app's own root; the SDK cannot publish
   * it into managed storage in place, so report that instead of half-moving.
   */
  async moveGjcSession(providerSessionId: string, sessionRoot: string, cwd: string, sourcePath?: string): Promise<GjcMovedSession> {
    this.#assertHealthy();
    return this.#withOperation(async () => {
      // Opening the authoritative row directly avoids scanning every session in
      // a large workspace and relying on picker metadata to find its id.
      const source = sourcePath ? await realpath(sourcePath) : undefined;
      if (source && dirname(source) !== await realpath(sessionRoot)) throw new Error('The session transcript is outside its session directory.');
      const manager = source ? await SessionManager.open(source, sessionRoot) : await resumeManager(providerSessionId, sessionRoot);
      if (manager.getSessionId() !== providerSessionId) throw new Error('The session transcript id does not match the conversation.');
      await manager.flush();
      await manager.moveTo(cwd);
      const transcriptPath = manager.getSessionFile();
      if (!transcriptPath) throw new Error('The SDK did not return a relocated transcript.');
      return { cwd: manager.getCwd(), transcriptPath };
    });
  }

  /**
   * `createBranchedSession` hands back the successor's file, not its session id,
   * so the id is read back from that file. The path returns with it: history,
   * the sidebar and resume all read the transcript a row points at, and a row
   * registered without one lists as an empty conversation.
   */
  async #branchedSession(transcriptPath: string, sessionRoot: string): Promise<GjcBranchedSession> {
    return {
      sessionId: (await SessionManager.open(transcriptPath, sessionRoot)).getSessionId(),
      transcriptPath,
    };
  }

  async abortGjcSession(sessionId: string): Promise<boolean> {
    this.#assertHealthy();
    return this.#withOperation(() => this.#abortGjcSession(sessionId));
  }

  async #abortGjcSession(sessionId: string): Promise<boolean> {
    const side = this.#liveBtwRuns.get(sessionId);
    if (side) {
      side.controller.abort();
      await side.completion.catch(() => undefined);
      return true;
    }
    const run = this.#runs.get(sessionId);
    if (!run) {
      // Stop pressed while the session is still being built (model and
      // credential resolution, createAgentSession): there is nothing to abort
      // yet, but there will be. Record it so the run ends before its prompt
      // instead of refusing the user and letting the turn go ahead.
      const starting = this.#starting.get(sessionId);
      if (!starting || starting.abortRequested) return false;
      starting.abortRequested = true;
      starting.recoverPrompt();
      this.#revision += 1;
      return true;
    }
    if (run.abortState !== 'idle') return false;
    run.abortState = 'aborting';
    // Set before awaiting: the SDK emits its aborted `message_end` while
    // `session.abort()` is still in flight, and that turn must not be reported
    // back to the user as an unexpected interruption.
    run.state.abortPending = true;
    run.btwAbort?.abort();
    this.#revision += 1;
    const closeAutomation = this.options.closeAutomationSession
      ?? (this.options.automationBridge
        ? (appSessionId: string) => closeGjcAutomationSession(appSessionId, this.options.automationBridge)
        : undefined);
    const automationCleanup = run.appSessionId && closeAutomation
      ? closeAutomation(run.appSessionId).catch(() => {})
      : Promise.resolve();
    try {
      await Promise.all([
        run.goals ? run.goals.stop() : run.session.abort(),
        run.delegation?.dispose(),
      ]);
      run.askController.dispose();
      run.abortState = 'aborted';
      run.state.abortRequested = true;
      this.#revision += 1;
      run.markAborted?.();
      if (!run.promptStarted) this.#starting.get(sessionId)?.recoverPrompt();
      await automationCleanup;
      return true;
    } catch {
      await automationCleanup;
      run.abortState = 'idle';
      run.state.abortPending = false;
      this.#revision += 1;
      return false;
    }
  }

  resolveGjcToolApproval(requestId: string, decision: unknown): boolean {
    this.#assertHealthy();
    // Resolution may synchronously enqueue an owned SDK continuation.
    this.#revision += 1;
    for (const run of this.#runs.values()) {
      if (run.askController.resolve(requestId, decision)) return true;
    }
    return false;
  }

  async inspectGjcGoal(scope: GjcGoalScope, providerSessionId: string, sessionRoot: string): Promise<GjcGoalSnapshot> {
    this.#assertAdmission();
    return this.#withOperation(() => this.#inspectGjcGoal(scope, providerSessionId, sessionRoot));
  }

  async #inspectGjcGoal(scope: GjcGoalScope, providerSessionId: string, sessionRoot: string): Promise<GjcGoalSnapshot> {
    // list/open can recover backups and persist replay sanitation. A goal read must
    // never acquire write ownership of a transcript an external CLI may be using.
    const matches = (await SessionManager.listForResumePickerReadOnly('', sessionRoot) as readonly unknown[])
      .filter(hasSessionLocation).filter((session) => session.id === providerSessionId);
    if (matches.length !== 1) throw new Error(FAILURE);
    const captured = SessionManager.captureTranscriptStrict(matches[0].path);
    if (captured.kind !== 'captured') throw new Error(FAILURE);
    const { snapshot } = captured;
    try {
      if (snapshot.identity.sessionId !== providerSessionId) throw new Error(FAILURE);
      // Validate an immutable copy with the SDK. Never construct a manager: even
      // recovery hydration can rebuild sidecars and write shared image blobs.
      const bytes = Buffer.from(snapshot.materialize());
      const storage = new MemorySessionStorage();
      storage.writeBytesOwnedSync(snapshot.identity.canonicalPath, bytes);
      const inspected = await SessionManager.inspectSessionTailReadOnly(snapshot.identity.canonicalPath, storage);
      if (inspected.kind === 'error' || inspected.identity.sessionId !== providerSessionId
        || inspected.identity.sha256 !== snapshot.identity.sha256) throw new Error(FAILURE);
      const entries = parseSessionEntries(bytes.toString('utf8'));
      const header = entries[0];
      if (header?.type !== 'session') throw new Error(FAILURE);
      const sessionEntries = entries.filter((entry): entry is SessionEntry => entry.type !== 'session');
      const byId = new Map(sessionEntries.map((entry) => [entry.id, entry]));
      const branch: SessionEntry[] = [];
      const visited = new Set<string>();
      // Match getBranch(): the last entry is the leaf, not every chronological mode change.
      for (let entry = sessionEntries.at(-1); entry && !visited.has(entry.id);
        entry = entry.parentId ? byId.get(entry.parentId) : undefined) {
        visited.add(entry.id);
        branch.push(entry);
      }
      branch.reverse();
      const { state, scope: owner } = readPersistedGjcGoal({ getBranch: () => branch });
      const actualCwd = await realpath(header.cwd);
      if (actualCwd !== (owner?.cwd ?? scope.cwd)) throw new Error('Goal working directory does not match the persisted session.');
      if (snapshot.revalidate().kind !== 'valid') throw new Error(FAILURE);
      return {
        supported: true, goal: state?.goal ?? null, runId: null,
        canControl: owner ? matchesGjcGoalOwner(owner, scope) : !state,
        resumeRequired: state?.goal.status === 'active',
      };
    } finally { snapshot.close(); }
  }

  async controlGjcGoal(runId: string, scope: GjcGoalScope, command?: GjcGoalCommand, stopAfterMutation = true): Promise<GjcGoalSnapshot> {
    this.#assertHealthy();
    return this.#withOperation(() => this.#controlGjcGoal(runId, scope, command, stopAfterMutation));
  }

  async #controlGjcGoal(runId: string, scope: GjcGoalScope, command?: GjcGoalCommand, stopAfterMutation: boolean = true): Promise<GjcGoalSnapshot> {
    const run = this.#runs.get(runId);
    if (!run || run.abortState !== 'idle' || !matchesGjcGoalOwner(run.goalScope, scope)) throw new Error('No controllable goal exists for this run.');
    if (!run.goals) {
      if (command) throw new Error('Start a goal after this run finishes.');
      return { supported: true, goal: null, runId, canControl: false, resumeRequired: false };
    }
    if (!command) return run.goals.snapshot();
    const snapshot = await run.goals.control(command);
    if (command.operation === 'pause' || command.operation === 'drop') {
      if (!stopAfterMutation) {
        // The native worktree runtime owns this run's cancellation/finalization.
        // Freeze further model changes while its caller stops that authority.
        run.goals.fenceMutations();
        return { ...snapshot, canControl: false };
      }
      if (!await this.abortGjcSession(runId)) throw new Error('The goal changed, but stopping the run could not be confirmed.');
      return { ...snapshot, runId: null, resumeRequired: command.operation === 'pause' };
    }
    return snapshot;
  }

  async #run(runId: string, message: string, options: Record<string, unknown>, config: SdkRunConfig, writer: GjcWorkerWriter): Promise<void> {
    let active: ActiveRun | undefined;
    // A session exists before its setup (model override, permissions,
    // subscriptions) finishes. Keeping it here means a setup failure disposes
    // it instead of leaving its endpoint held against every later retry.
    let created: ActiveRun['session'] | undefined;
    let runError: unknown;
    let didRunFail = false;
    let disposalError: Error | undefined;
    try {
      await this.#runInner(runId, options, config, writer, message, (value) => { active = value; }, (session) => { created = session; });
    } catch (error) {
      if (isGjcCleanupUnconfirmedError(error)) throw this.#poison();
      // Diagnostics stay opt-in and never reach Protocol frames.
      if (process.env.GJC_BUN_ADAPTER_DEBUG === '1') {
        console.error('[gjc-bun-adapter]', error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error));
      }
      runError = error;
      didRunFail = true;
    }
    if (active) {
      const run = active;
      run.settling = true;
      this.#revision += 1;
      // Keep the shared SDK session alive until its independent question has
      // released the captured scope. No new side questions enter settling runs.
      await run.liveBtw?.completion.catch(() => undefined);
      const cleanups: Array<readonly [string, () => unknown]> = [
        ['goals', () => run.goals?.dispose()],
        ['subscriptions', () => run.unsubscribe()],
        ['ask controller', () => run.askController.dispose()],
        ['delegation', () => run.delegation?.dispose()],
        ['SDK session', () => disposeSdkSession(run.session)],
      ];
      for (const [label, cleanup] of cleanups) {
        try { await cleanup(); }
        catch (error) {
          // Which step failed and why used to be discarded, leaving only
          // "GJC SDK session disposal failed." in the worker log and no way to
          // tell a transient teardown from a real one.
          console.error(
            `GJC SDK session disposal failed (${label}):`,
            error instanceof Error ? error.stack ?? error.message : String(error),
          );
          disposalError ??= new Error(FAILURE, { cause: error });
        }
      }
      if (disposalError) throw this.#poison();
      // Only a completed physical teardown plus its live ownership receipt may
      // retire this session. Source hashes and logical terminal events are not idle proof.
      if (this.#sdkSessionOwners.has(run.session)) {
        const activity = readSdkLifecycleOwner(run.session, 'sdk_background_ownership_unproven');
        if (activity.starting + activity.queued + activity.running + activity.settling === 0) {
          for (const reason of activity.unknown) this.#sdkCoverageFailures.add(reason);
          if (!activity.complete && !activity.unknown.length) this.#sdkBackgroundOwnershipUnproven = true;
          this.#sdkSessionOwners.delete(run.session);
        }
      }
      this.#assertHealthy();
      this.#runs.delete(runId);
      this.#revision += 1;
      forwardPromptTerminal(writer, run.state, didRunFail ? runError ?? new Error(FAILURE) : undefined);
    } else if (created) {
      // The session was built but never became an active run, so its setup
      // failed. Dispose it here or the SDK keeps the endpoint alive and every
      // retry of this conversation is refused as a duplicate live session.
      try {
        await disposeSdkSession(created);
        this.#sdkSessionOwners.delete(created);
        this.#revision += 1;
      } catch (error) {
        console.error(
          'GJC SDK session disposal failed (unregistered session):',
          error instanceof Error ? error.stack ?? error.message : String(error),
        );
        throw this.#poison();
      }
    }
    this.#assertHealthy();
    if (didRunFail) throw runError;
  }

  async #runInner(runId: string, options: Record<string, unknown>, config: SdkRunConfig, writer: GjcWorkerWriter, message: string, setActive: (run: ActiveRun) => void, setCreated: (session: ActiveRun['session']) => void): Promise<void> {
    {
      const resumedId = typeof options.sessionId === 'string' && options.sessionId ? options.sessionId : undefined;
      const sessionManager = resumedId
        ? await resumeManager(resumedId, config.sessionRoot)
        : config.managedSessionScope === true
          // No destination: the SDK's managed store for this cwd, which is the
          // directory the CLI's `/resume` scans. An explicit root is kept for
          // tests and isolated dev runs that pin GJC_LIVE_SESSION_DIR.
          ? SessionManager.create(config.cwd)
          : SessionManager.create(config.cwd, config.sessionRoot);
      const globalSettings = this.options.settings
        ?? await this.options.loadSettings?.()
        ?? await Settings.init(
          process.env.GJC_WORKER_AGENT_DIR ? { agentDir: process.env.GJC_WORKER_AGENT_DIR } : {},
        );
      this.#baseSettings = globalSettings;
      const configuredModelId = config.modelId === 'default'
        ? await configuredDefaultModelIdWithRefresh(
          globalSettings,
          this.authStorage,
          this.modelRegistry,
          config.credential,
          config.modelProfile,
        )
        : config.modelId;
      // Settings.init is process-global, but each run receives a cwd-specific
      // clone before session creation. A Bun worker can serve multiple project
      // sessions, and the clone keeps their project settings and overrides isolated.
      const settings = await globalSettings.cloneForCwd(config.cwd);
      applyGjcToolSettingsPolicy(settings);
      if (config.chatMode) {
        settings.override('skills.enabled', false);
        settings.override('memory.backend', 'off');
        settings.override('mcp.enableProjectConfig', false);
      }
      applyGjcCompactionPolicy(settings);
      const builtinBrowserAvailable = config.builtinBrowserAvailable === true
        && Boolean(config.appSessionId);
      const computerAvailable = !config.chatMode && config.computerAvailable === true && Boolean(config.appSessionId);

      const browserBackend = applyGjcBrowserBackend(
        settings,
        config.browserBackend,
        this.options.probeAsideCli ?? probeAsideCli,
        this.options.probeEgoBrowserCli ?? probeEgoBrowserCli,
        {
          platform: this.options.platform ?? process.platform,
          ...(typeof config.appSessionId === 'string' && config.appSessionId ? { appSessionId: config.appSessionId } : {}),
        },
      );
      const trustedBuiltinBrowserAvailable = builtinBrowserAvailable && browserBackend.exposesBuiltinTool;
      const goalScope = config.appSessionId && config.goalOwner
        ? { appSessionId: config.appSessionId, owner: config.goalOwner, cwd: await realpath(config.cwd),
            projectPath: await realpath(typeof options.projectPath === 'string' ? options.projectPath : config.cwd) }
        : undefined;
      // Requested delegation names are replaced below by the checked app
      // executor. Its children explicitly disable goal lifecycle operations.
      const goalEnabled = !config.chatMode && config.goalUiVersion === 1 && Boolean(goalScope);
      if (config.goalCommand && !goalEnabled) throw new Error('Goal controls are unavailable in this view.');
      settings.override('goal.enabled', goalEnabled);
      const askController = new GjcBunAskController(writer);
      // Native host access is attached only when the server resolved a policy;
      // the tool re-checks that snapshot on every call. It shares the run's ask
      // controller so a host write can ask the user before it runs.
      const hostTools = !config.chatMode && config.hostControl
        ? [createHostControlTool(config.hostControl, { ui: askController.uiContext })]
        : [];
      // The user's phone is reached through the server, so every ordinary app
      // session has the tool no matter which device the user is typing on.
      const phoneTools = !config.chatMode && config.appSessionId
        ? [createGjcPhoneTool(
          config.appSessionId, askController.uiContext, this.options.automationBridge, config.permissions?.mode,
        )]
        : [];
      const appTools = [...hostTools, ...phoneTools];
      const model = configuredModelId === GJC_COPILOT_AUTO_MODEL_ID
        ? await resolveCopilotAutoModel(
          this.authStorage,
          this.modelRegistry,
          config.credential,
          message,
          Array.isArray(config.images) && config.images.length > 0,
        )
        : await modelForWithRefresh(this.modelRegistry, configuredModelId);
      const resolvedCredential = await credentialFor(this.authStorage, config.credential, model, this.modelRegistry);
      let delegation: GjcDelegationExecutor | undefined;
      try {
        const permissionProvider = config.permissions
          ? createGjcPermissionProvider(config.permissions, askController, writer)
          : undefined;
        const sessionOptions: Parameters<typeof createAgentSession>[0] = {
          // The app hosts the runtime in-process, so the full gjc CLI may be
          // absent; the note says so without narrowing what the model may do.
          systemPrompt: (defaults: string[]) => [
            ...(config.chatMode ? [CHAT_SYSTEM_PROMPT] : [...defaults, GAJAE_APP_ENV_NOTE]),
            ...(browserBackend.appInstructions ? [browserBackend.appInstructions] : []),
          ],
          cwd: config.cwd,
          // The worker is started with its own agent directory, and the session
          // factory otherwise defaults to ~/.gjc/agent - so skills, prompts and
          // credentials would be discovered somewhere the worker never wrote.
          ...(this.options.agentDir ? { agentDir: this.options.agentDir } : {}),
          // Extension modules (agent, project `.gjc/extensions`, plugin and
          // settings modules) load through the runtime's own discovery, as in
          // the GJC CLI. A session that loads one reports
          // `sdk_extension_effects_unrepresented`, like a discovered hook does.
          sessionManager,
          // The SDK defaults provider/cache identity to this manager's logical
          // ID, including on exact-ID resume. Supplying the same ID explicitly
          // instead makes SDK 0.15.6 expose a transcript-path endpoint tuple as
          // tool getSessionId()/GJC_SESSION_ID, which workflow skills reject.
          // Keep the SDK's default logical endpoint and transition rekeying.
          settings,
          authStorage: this.authStorage,
          modelRegistry: this.modelRegistry,
          model,
          ...(
            config.effort && config.effort !== 'default' && config.effort !== 'inherit'
              ? { thinkingLevel: config.effort }
              : {}
          ),
          ...(resolvedCredential.credentialSelector
            ? { credentialSelector: resolvedCredential.credentialSelector }
            : {}),
          ...(config.chatMode ? { disableExtensionDiscovery: true, enableMcpAutoload: false, enableLsp: false, skipPythonPreflight: true, skills: [], rules: [], contextFiles: [], promptTemplates: [], slashCommands: [] } : {}),
          toolNames: [...new Set([...(config.chatMode ? CHAT_TOOL_NAMES : config.toolNames), 'ask', ...(goalEnabled ? ['goal'] : [])])]
            // The app WebView transport replaces the runtime's browser tool when
            // it is ready; otherwise the runtime's own tool runs, as in the CLI.
            .filter((name) => name !== 'browser' || browserBackend.exposesBuiltinTool)
            // The paired companion is a run tool only while the user's
            // computer-use switch is on and a device is trusted.
            .filter((name) => name !== 'computer' || computerAvailable),
          spawns: config.chatMode ? 'deny' : config.spawns,
          goalToolAllowedOps: goalEnabled ? GJC_GOAL_MODEL_OPERATIONS : [],
          bashAllowedPrefixes: config.bashPolicy.allowedPrefixes,
          ...(config.bashPolicy.restrictionProfile ? { bashRestrictionProfile: config.bashPolicy.restrictionProfile } : {}),
          hasUI: true,
          ...(config.appSessionId ? {
            automationTools: serializeGjcDelegationAutomationTools(selectGjcAutomationTools(createGjcAutomationTools(
              config.appSessionId,
              askController.uiContext,
              this.options.automationBridge,
              config.permissions?.mode,              ), browserBackend, trustedBuiltinBrowserAvailable, computerAvailable)),
          } : {}),
        };
        if (!config.chatMode && config.toolNames.some((name) => GJC_APP_DELEGATION_TOOL_NAMES.includes(name as 'task' | 'subagent'))) {
          delegation = new GjcDelegationExecutor({
            parent: sessionManager, session: () => result.session, sessionOptions,
            permissionProvider, createSession: this.options.createSessionFactory,
            // Settlement is reported after the durable receipt is written, so the
            // client can fold live status onto the same authoritative snapshot.
            onDelegationSettled: (update) => writer.send({ kind: 'delegation_updated', delegation: update }),
          });
          delegation.setToolUIContext(askController.uiContext);
        }
        this.#assertHealthy();
        if (!config.chatMode) refreshGjcMcpDiscovery(config.cwd, this.options.agentDir);
        const result = await Promise.resolve().then(() => (this.options.createSessionFactory ?? createAgentSession)({
          ...sessionOptions,
          // CustomTool is the public SDK replacement API. Never construct the
          // built-in executor: it does not inherit the app permission boundary.
          toolNames: sessionOptions.toolNames!.filter((name) => !GJC_APP_DELEGATION_TOOL_NAMES.includes(name as 'task' | 'subagent')),
          ...(delegation || appTools.length > 0
            ? { customTools: [...(delegation?.tools() ?? []), ...appTools] }
            : {}),
          // The app executor above receives the configured role policy. Only
          // native SDK spawning is denied for goal/delegation-capable sessions.
          spawns: delegation || goalEnabled ? 'deny' : sessionOptions.spawns,
        })).catch((error: unknown) => {
          // No returned owner: even a patched factory's rejection is not a
          // receipt for every fallible discovery/extension implementation.
          this.#sdkBackgroundOwnershipUnproven = true;
          this.#revision += 1;
          throw error;
        });
        const ownership = readSdkLifecycleOwner(result.session, 'sdk_background_ownership_unproven');
        if (ownership.unknown.includes('sdk_background_ownership_unproven')) this.#sdkBackgroundOwnershipUnproven = true;
        else this.#sdkSessionOwners.add(result.session);
        setCreated(result.session);
        // Retry and follow-ups reuse hydrated history, bypassing attachment intake.
        // Correct only the provider copy, never the session's persisted messages.
        const agent = result.session.agent;
        const stream = agent.streamFn.bind(agent);
        type StreamMessage = { role: string; content: string | Array<{ type: string; data?: string; mimeType?: string }> };
        agent.streamFn = (model: unknown, context: { messages: StreamMessage[] }, options: unknown) => {
          const messages = context.messages.map(message => {
            if (message.role !== 'user' || !Array.isArray(message.content)) return message;
            let content: typeof message.content | undefined;
            for (const [index, part] of message.content.entries()) {
              if (part.type !== 'image' || typeof part.data !== 'string') continue;
              const mimeType = replayImageType(part.data);
              if (!mimeType || mimeType === part.mimeType) continue;
              content ??= message.content.slice();
              content[index] = { ...part, mimeType };
            }
            return content ? { ...message, content } : message;
          });
          return stream(model, { ...context, messages }, options);
        };
        this.#revision += 1;
        if (config.chatMode && result.session.getActiveToolNames().some((name: string) => !(CHAT_TOOL_NAMES as readonly string[]).includes(name))) {
          throw new Error('Chat mode refused unexpected runtime tools.');
        }
        this.#assertHealthy();
        if (config.modelProfile) {
          await activateModelProfile({
            session: result.session,
            modelRegistry: this.modelRegistry,
            settings,
            profileName: config.modelProfile,
          });
        } else if (config.modelId !== 'default') {
          // createAgentSession receives the requested model, but a resumed
          // session can still restore its previously configured default role
          // chain when the turn starts. Mirror the upstream CLI's explicit
          // --model startup override so the app's session pin owns both the
          // live model and the default fallback controller for this run.
          const thinkingLevel = config.effort && config.effort !== 'default' && config.effort !== 'inherit'
            ? config.effort
            : undefined;
          await result.session.setModelTemporary(model, thinkingLevel, {
            persistAsSessionDefault: true,
            cause: 'startup-override',
          });
          result.session.setConfiguredModelChain(
            'default',
            [`${model.provider}/${model.id}`],
            'startup-override',
            undefined,
            true,
          );
          result.session.seedDefaultFallbackResolution(0, []);
        }
        if (resolvedCredential.credential) writer.setCredential?.(resolvedCredential.credential);
        writer.setModel?.(model.id);
        // A resumed transcript may have restored an unavailable previous model.
        // An explicit startup override above can already have resolved it. Only
        // reject when the actual model still disagrees with the requested one.
        if (result.modelFallbackMessage && !(config.modelId !== 'default' && !config.modelProfile
          && result.session.model?.id === model.id && result.session.model?.provider === model.provider)) {
          throw new GjcModelResolutionError();
        }
        result.setToolUIContext(askController.uiContext, true);
        if (config.permissions) {
          // The runtime's SDK permission mode defaults to `allow`, which runs
          // bash and destructive edits without a word. Switching to `prompt`
          // routes every gated call through the project's policy instead. A
          // runtime without the gate cannot honour the policy, so fail closed
          // rather than run a session the user believes is asking.
          const session: ActiveRun['session'] = result.session;
          if (typeof session.setSdkPermissionMode !== 'function' || typeof session.setSdkPermissionProvider !== 'function') {
            throw new Error(FAILURE);
          }
          session.setSdkPermissionMode('prompt');
          session.setSdkPermissionProvider(permissionProvider);
        }
        const state: SdkRunState = { abortRequested: false, abortPending: false, terminalEmitted: false, finalError: false };
        // The adapter is the only place holding the live session, so the
        // footer snapshot is read here and handed to the event mapper.
        let goals: GjcGoalSession | undefined;
        // Compaction can rewrite history without resuming a manual retry.
        // Observe real turn activity rather than treating a rewrite as an answer.
        const retryRecovery = { compacted: false, activityAfterCompaction: false, completedAnswer: false };
        const unsubscribe = result.session.subscribe((event: unknown) => {
          this.#revision += 1;
          goals?.onEvent(event);
          if (config.retryLastTurn && event !== null && typeof event === 'object') {
            const frame = event as Record<string, unknown>;
            if (frame.type === 'auto_compaction_start') {
              retryRecovery.compacted = false;
              retryRecovery.activityAfterCompaction = false;
            } else if (frame.type === 'auto_compaction_end') {
              retryRecovery.compacted = frame.action !== 'handoff' && Boolean(frame.result)
                && frame.aborted !== true && frame.skipped !== true
                && !frame.errorMessage && frame.publicationError === undefined;
              retryRecovery.activityAfterCompaction = false;
            } else if (frame.type === 'agent_start' || frame.type === 'message_start'
              || frame.type === 'message_update' || frame.type === 'message_end'
              || frame.type === 'tool_execution_start') {
              if (retryRecovery.compacted) retryRecovery.activityAfterCompaction = true;
              if (frame.type === 'message_end' && frame.message !== null && typeof frame.message === 'object') {
                const row = frame.message as Record<string, unknown>;
                if (row.role === 'assistant' && row.stopReason === 'stop') retryRecovery.completedAnswer = true;
              }
            }
          }
          // An ephemeral /btw turn is observed through its own delta callback;
          // its provider events must never be projected into the main transcript.
          if (!config.btw) {
            forwardSdkEvent(
              event,
              writer,
              state,
              () => ({ ...readSessionSnapshot(result.session, sessionManager), ...(goals ? { goal: goals.snapshot() } : {}) }),
            );
          }
        });
        const activeRun: ActiveRun = {
          markAborted: writer.setAborted,
          ...(goalScope ? { goalScope } : {}),
          session: result.session,
          sessionManager,
          unsubscribe,
          askController,
          state,
          abortState: 'idle',
          settling: false,
          ...(delegation ? { delegation } : {}),
          ...(config.appSessionId ? { appSessionId: config.appSessionId } : {}),
        };
        setActive(activeRun);
        this.#runs.set(runId, activeRun);
        this.#revision += 1;
        if (goalEnabled && goalScope) {
          goals = new GjcGoalSession(result.session, sessionManager, goalScope, runId,
            (goal) => writer.send({ kind: 'status', text: 'session_state', sessionState: { goal } }),
            () => this.abortGjcSession(runId));
          activeRun.goals = goals;
          activeRun.goalScope = goalScope;
          await goals.restore();
          await installGjcGoalTool(result.session, goals);
        }
        if (this.#starting.get(runId)?.abortRequested) {
          // Aborted before it had a session. No prompt, no terminal frame
          // (the app already completed the run as aborted when the abort was
          // accepted), and no session id: an empty transcript that the next
          // turn would try to resume does not exist on disk.
          activeRun.abortState = 'aborted';
          state.abortPending = true;
          state.abortRequested = true;
          this.#revision += 1;
          return;
        }
        const startingSessionId = sessionManager.getSessionId();
        if (!resumedId) writer.setSessionId?.(startingSessionId);
        const initialSnapshot = readSessionSnapshot(result.session, sessionManager);
        if (initialSnapshot || goals) writer.send({ kind: 'status', text: 'session_state', sessionState: { ...initialSnapshot, ...(goals ? { goal: goals.snapshot() } : {}) } });
        if (config.btw) {
          // The runtime owns the side-chat contract: a frozen, visible-text-only
          // scope and an ephemeral turn that persists nothing and runs no tools.
          // Only its deltas cross the run writer, and the session is disposed
          // below exactly as after an ordinary turn.
          const controller = new AbortController();
          activeRun.btwAbort = controller;
          const scope = result.session.createBtwConversationScope(
            'You are answering inside an ephemeral multi-turn side chat for the interactive session.\n'
            + 'Treat the conversation so far as read-only context and answer the side-chat question directly.\n'
            + 'Do not use tools or request hidden session state. Any tool call you emit is discarded without being run.\n'
            + 'Earlier side-chat exchanges, when present, follow this instruction; answer only the latest side-chat question.',
          );
          try {
            const { replyText } = await result.session.runEphemeralTurn({
              purpose: 'btw',
              turn: { question: config.btw.question, scope },
              contextExchanges: config.btw.exchanges,
              onTextDelta: (delta: string) => writer.send({ kind: 'stream_delta', content: delta }),
              signal: controller.signal,
            });
            writer.send({ kind: 'stream_end', content: replyText });
          } catch (error) {
            // Stop is not a failed side question; the aborted turn just ends.
            if (!controller.signal.aborted) throw error;
          } finally {
            result.session.releaseBtwConversationScope(scope);
          }
          return;
        }
        if (config.btwHandoff) {
          // The runtime's `promptCustomMessage` is what `/btw-handoff` uses:
          // one displayed custom message carrying the completed exchanges,
          // followed by an ordinary turn with the normal tools. The custom
          // message is what the transcript renders as the handoff marker;
          // `renderBtwHandoffMessage` keeps the payload nonce-framed exactly
          // as the CLI does. The run itself provides cancellation and terminal
          // ownership, so no side-chat scope is needed here.
          await result.session.promptCustomMessage({
            customType: BTW_HANDOFF_MESSAGE_TYPE,
            content: renderBtwHandoffMessage(config.btwHandoff),
            display: true,
            details: { exchangeCount: config.btwHandoff.length },
            attribution: 'user',
          });
          return;
        }
        const retryLastTurn = config.retryLastTurn === true;
        let promptMessage: string | null = retryLastTurn ? null : message;
        if (!retryLastTurn && config.goalCommand) {
          const goal = await goals!.control(config.goalCommand);
          promptMessage = config.goalCommand.operation === 'create' || config.goalCommand.operation === 'resume'
            ? `Work on this goal: ${goal.goal!.objective}`
            : null;
        }
        const commandMatch = retryLastTurn ? null : /^\/([^\s]+)(?:\s+(.*))?$/.exec(message.trim());
        const commandName = commandMatch?.[1];
        if (commandName && GJC_APP_BUILTIN_COMMAND_NAMES.has(commandName)) {
          const requestedExportPath = commandName === 'export' ? commandMatch?.[2]?.trim() : '';
          // Resolved before `output` so the stdout message can name the file the
          // command wrote; the app then offers it for download. `/export`
          // writes through a relative path resolved against the worker's process
          // cwd, and one worker serves every session, so the destination is
          // resolved against this run's own project directory before the handler
          // sees it, as the CLI resolves it against its own cwd.
          const exportPath = commandName === 'export'
            ? resolveExportCommand(message, config.cwd, sessionManager.getSessionFile())
            : ({ kind: 'passthrough' } as const);
          const output = (text: string) => {
            const content = normalizeBuiltinCommandStdout(text);
            // The upstream exporter can corrupt a nested relative path in its
            // own error text. The original command is the only authoritative
            // source, so report that rather than trying to reconstruct it.
            const corruptedExportPath = commandName === 'export'
              && requestedExportPath
              && content.includes('\uFFFD');
            const safeContent = corruptedExportPath
              ? `Failed to export "${requestedExportPath}"${content.includes('ENOENT') ? ': ENOENT' : ''}: the upstream export command returned a corrupted path.`
              : content;
            // Naming the destination is what lets the app offer the file for
            // download. A failed export wrote nothing there, and the control
            // reports that instead of quietly disappearing.
            const written = exportPath.kind === 'rejected'
              ? undefined
              : ('outputPath' in exportPath ? exportPath.outputPath : undefined);
            // The message is the only record the chat itself keeps, and the
            // transcript the app reloads need not carry the extra field. The
            // file outlives both, so the sidebar's export list is sourced from
            // this record instead of from the conversation.
            if (written) {
              void recordProjectExport({
                path: written,
                projectPath: config.cwd,
                sessionId: config.appSessionId ?? null,
                at: new Date().toISOString(),
              }).catch(() => undefined);
            }
            writer.send({
              kind: 'text',
              role: 'assistant',
              content: safeContent,
              isLocalCommandStdout: true,
              ...(written ? { exportPath: written } : {}),
            });
          };
          if (exportPath.kind === 'rejected') {
            output(exportPath.reason);
            promptMessage = null;
          } else {
            const commandResult = await (this.options.executeBuiltinCommand ?? executeAcpBuiltinSlashCommand)(
              exportPath.kind === 'resolved' ? exportPath.message : message,
              {
                session: result.session,
                sessionManager,
                settings,
                cwd: config.cwd,
                output,
                refreshCommands: () => {},
                reloadPlugins: async () => {},
              },
            );
            if (commandResult && 'consumed' in commandResult) {
              promptMessage = null;
            } else if (commandResult && 'prompt' in commandResult) {
              promptMessage = commandResult.prompt;
            }
          }
          if (commandName === 'compact') {
            const snapshot = readSessionSnapshot(result.session, sessionManager);
            if (snapshot) writer.send({ kind: 'status', text: 'session_state', sessionState: snapshot });
          }
        }
        // The runtime's TUI titles a session from its first message with a
        // smol-model completion and records it in the transcript header. The
        // SDK session never does that on its own, so the app mirrors the TUI
        // here: the first turn of a new session, unless the user already named
        // it or opted out. The title reaches the app as a `session_title`
        // message that the server stores and never shows as chat.
        const titleTask = !resumedId && promptMessage !== null && !sessionManager.getSessionName() && !sessionTitlesDisabled()
          ? this.#withTitleTask(async () => {
              const title = await (this.options.generateSessionTitle ?? runtimeSessionTitle)(message, this.modelRegistry, settings, model);
              if (!title || !(await sessionManager.setSessionName(title, 'auto'))) return;
              writer.send({ kind: 'session_title', title: sessionManager.getSessionName(), source: 'auto', sessionId: sessionManager.getSessionId() });
            })
          : null;
        // Stop can land after the session exists but before its first prompt:
        // goal control, a builtin command and the title task all await here,
        // and `session.abort()` has nothing to interrupt yet. Without this the
        // turn starts anyway and Stop reads as "pause, then resume".
        if (activeRun.abortState !== 'idle') promptMessage = null;
        let promptError: unknown;
        try {
          if (retryLastTurn) {
            // Use the runtime's own retry rather than trimming the transcript
            // and prompting the old text again. It retries an interrupted tail
            // as well as a failed assistant response, and leaves the user turn
            // and every completed tool call in place.
            if (activeRun.abortState === 'idle') {
              this.#assertHealthy();
              // The runtime's retry removes exactly one failed assistant row.
              // A turn that exhausted its provider retries persists one row per
              // attempt, so a usage limit that failed four times leaves four
              // assistant errors: dropping one leaves an assistant tail,
              // `agent.continue()` refuses it from inside the scheduled
              // continuation ("Cannot continue from message role: assistant"),
              // and the run ended at once with no answer. Drop every
              // undeliverable assistant row first so the continuation sees the
              // user or tool-result turn it needs.
              const messages = result.session.agent.state.messages;
              const trimmed = trimUndeliverableAssistantTail(messages);
              const failRetryNotStarted = (): never => {
                const reason = 'The retry did not start: this turn could not be continued. Send a new message instead.';
                writer.send({ kind: 'error', content: reason });
                activeRun.state.finalError = true;
                throw Object.assign(new Error(reason), { code: 'retry_not_started' });
              };
              // A completed answer is neither a failed nor an interrupted turn,
              // so the runtime's retry returns false without doing anything.
              // Failing the request for that reached the chat as the generic
              // worker-failure text on a healthy worker; say what happened
              // instead and leave the completed answer as the transcript's tail.
              if (isCompletedAssistantTail(trimmed[trimmed.length - 1])) {
                writer.send({
                  kind: 'system_notice',
                  level: 'info',
                  content: 'Nothing to retry: the last turn already completed. Send a new message to continue.',
                });
              } else {
                if (trimmed.length !== messages.length) {
                  result.session.agent.replaceMessages(trimmed, {
                    historyRewrite: { reason: 'retry', preserveSeededPrefix: true },
                  });
                }
                // Compaction owns the session while it runs and `retry()`
                // answers false without starting anything. Its refusal used to
                // become the run's answer - "the retry did not start" - while
                // the compaction that caused it finished a moment later.
                const compactionDeadline = Date.now() + RETRY_COMPACTION_WAIT_MS;
                while (result.session.isCompacting && activeRun.abortState === 'idle' && Date.now() < compactionDeadline) {
                  await new Promise<void>((resolve) => { setTimeout(resolve, 20); });
                }
                // A retry that never started leaves the transcript exactly as it
                // was. Compare rows, not counts: a compaction that runs as the
                // retry starts rewrites the transcript into a much shorter
                // summary, and a count comparison called that ran turn "not
                // started".
                if (activeRun.abortState !== 'idle') return;
                if (result.session.isCompacting) failRetryNotStarted();
                const beforeRetry = result.session.agent.state.messages.slice();
                const accepted = await result.session.retry();
                await result.session.waitForIdle();
                if (activeRun.abortState !== 'idle') return;
                const afterRetry = result.session.agent.state.messages;
                const retryStarted = afterRetry.length !== beforeRetry.length
                  || afterRetry.some((row: unknown, index: number) => row !== beforeRetry[index]);
                if (retryRecovery.compacted
                  && !retryRecovery.completedAnswer && !retryRecovery.activityAfterCompaction
                  && !result.session.isCompacting) {
                  // The user explicitly requested continuation, but the SDK's
                  // retry ended without resuming after compaction (compaction can
                  // restore error rows that agent.continue() rejects). Resume once
                  // from the saved summary with the current model. Never replay
                  // the original prompt or automatically repeat completed tools.
                  writer.send({ kind: 'system_notice', level: 'info',
                    content: 'Retry was interrupted by context compaction; resuming from the compacted conversation.' });
                  state.finalError = false;
                  delete state.failureKind;
                  await result.session.prompt('Continue the unfinished work from my most recent request using the compacted conversation context. Preserve completed work and tool results; do not repeat completed actions.');
                  await result.session.waitForIdle();
                  if (activeRun.abortState !== 'idle') return;
                  if (!retryRecovery.completedAnswer && !retryRecovery.activityAfterCompaction) failRetryNotStarted();
                } else if (!accepted || !retryStarted
                  || (retryRecovery.compacted && !retryRecovery.completedAnswer && !retryRecovery.activityAfterCompaction)) {
                  // A changed transcript alone does not prove a resumed turn.
                  failRetryNotStarted();
                }
              }
            }
          } else if (promptMessage !== null) {
            this.#assertHealthy();
            // Pass supported raster images (and extracted video key frames)
            // natively via `options.images` so the model sees them in the same
            // turn without `<images_input>` boilerplate. Fall back to path tags
            // for non-vision models, SVGs, oversized files, or missing files.
            const supportsVision = !Array.isArray(model?.input) || model.input.includes('image');
            const prepared = await preparePromptAttachments(promptMessage, config.images, {
              cwd: config.cwd,
              supportsVision,
            });
            activeRun.promptStarted = true;
            writer.send({ kind: 'status', text: 'prompt_started' });
            await result.session.prompt(
              prepared.text,
              prepared.images.length > 0 ? { images: prepared.images } : undefined,
            );
            // Keep the SDK owner alive until its queued overflow recovery and
            // automatic maintenance have settled, just as for explicit retry.
            await result.session.waitForIdle();
          }
          const isUnrecoveredEmptyStop = () => Boolean(state.emptyStop)
            && activeRun.abortState === 'idle'
            && !state.abortRequested
            && !state.abortPending
            && !state.finalError;
          // Some providers (e.g. antigravity-acp) can settle an end_turn with
          // only a thinking block and no text or tool call. Retry once so the
          // user gets their answer, and warn if the retry still yields nothing.
          if (isUnrecoveredEmptyStop()) {
            state.emptyStop = false;
            writer.send({ kind: 'status', text: 'Model returned no text after thinking; retrying…' });
            await result.session.prompt(
              'Your previous response stopped after thinking without returning any text or tool call. Please provide your response to the user now.',
            );
            await result.session.waitForIdle();
            if (isUnrecoveredEmptyStop()) {
              writer.send({
                kind: 'system_notice',
                level: 'warning',
                content: 'The model finished thinking without returning a response. Please retry or switch models.',
              });
            }
          }
        } catch (error) {
          promptError = error;
        }
        // `/handoff` rekeys this manager onto a successor session: the same
        // conversation continues under a new id. The app has to follow it, and
        // the only precise way to know which session that is, is to say so -
        // otherwise the client guesses from whichever session appears next.
        const successorSessionId = sessionManager.getSessionId();
        if (successorSessionId && successorSessionId !== startingSessionId) {
          writer.send({ kind: 'status', text: 'session_handoff', handoffSessionId: successorSessionId });
        }
        if (titleTask) {
          let grace: ReturnType<typeof setTimeout> | undefined;
          const requestedGrace = this.options.sessionTitleGraceMs;
          const graceMs = requestedGrace !== undefined && Number.isSafeInteger(requestedGrace) && requestedGrace >= 0
            ? Math.min(requestedGrace, SESSION_TITLE_GRACE_MS) : SESSION_TITLE_GRACE_MS;
          await Promise.race([titleTask, new Promise<void>((resolve) => { grace = setTimeout(resolve, graceMs); })]);
          clearTimeout(grace);
        }
        if (!resolvedCredential.credential) {
          // The runtime chose the account on the first request; report that row.
          const rowId = this.authStorage.getSessionCredentialRowId(model.provider, result.session.credentialSessionId);
          if (rowId !== undefined) writer.setCredential?.({ kind: 'stored', providerId: model.provider, credentialId: rowId });
        }
        await delegation?.dispose();
        if (promptError !== undefined) throw promptError;
      } finally {
        try { await delegation?.dispose(); }
        finally { resolvedCredential.dispose(); }
      }
    }
  }
}

/**
 * The SDK's in-process tools render through a process-global theme instance that
 * only the GJC CLI entrypoints initialize. The app drives the SDK programmatically,
 * so without this the first option-bearing `ask` dereferences an undefined `theme`
 * ("undefined is not an object (evaluating 'theme.status')") and kills the worker.
 * The watcher stays off: this process owns stdout for Protocol v1 and must not grow
 * SIGWINCH or theme-file listeners.
 */
export async function ensureSdkThemeInitialized(): Promise<void> {
  if (theme) return;
  await initTheme(false);
}

export async function createGjcBunSdkAdapter(agentDir: string = process.env.GJC_WORKER_AGENT_DIR ?? '', sdkPatch?: VerifiedSdkPatch): Promise<GjcBunSdkAdapter> {
  if (!agentDir) throw new Error(FAILURE);
  if (!installGjcCliShim() && !warnedAboutGjcCliShim) {
    warnedAboutGjcCliShim = true;
    console.warn('Could not install the bundled gjc CLI shim; bundled workflow skills may be unavailable.');
  }
  // Capture the app-owned bridge capability in trusted adapter memory, then
  // remove it before the SDK creates bash tools whose child processes inherit
  // the worker environment. The model can use the injected tools but cannot
  // print or reuse the bridge token through shell commands.
  const automationBridge = takeGjcAutomationBridgeTransport();
  const traceStartup = async <T>(stage: string, operation: () => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    console.warn(`GJC worker startup: ${stage} started`);
    try {
      const result = await operation();
      console.warn(`GJC worker startup: ${stage} completed in ${Date.now() - startedAt}ms`);
      return result;
    } catch (error) {
      console.warn(`GJC worker startup: ${stage} failed after ${Date.now() - startedAt}ms`);
      throw error;
    }
  };
  const [authStorage, , settings] = await Promise.all([
    traceStartup('auth storage', () => discoverAuthStorage(agentDir)),
    traceStartup('theme', () => ensureSdkThemeInitialized()),
    traceStartup('settings', () => Settings.init({ agentDir })),
  ]);
  // The SDK fully retired the 'google-antigravity' OAuth provider: it is no
  // longer listed by getOAuthProviders(), cannot sign in or discover models,
  // and its quota is excluded from the app's display. A credential saved
  // before that retirement has no remaining use and no UI path to remove it
  // (the login/logout dialog only lists getOAuthProviders()), so drop it here,
  // once, at worker startup. The native 'agy' ACP provider is unaffected.
  if (authStorage.exportSnapshot().credentials.some((credential: { provider: string }) => credential.provider === 'google-antigravity')) {
    await traceStartup('retire legacy Antigravity credential', () => authStorage.logout('google-antigravity')).catch((error) => {
      console.warn('GJC worker startup: could not remove the retired google-antigravity credential:', error instanceof Error ? error.message : String(error));
    });
  }
  console.warn('GJC worker startup: constructing model registry');
  const modelRegistry = new ModelRegistry(authStorage, undefined, settings, { agentDir });
  await traceStartup('model discovery', () => modelRegistry.refresh());
  return new GjcBunSdkAdapter(authStorage, modelRegistry, {
    sdkPatch,
    settings,
    agentDir,
    ...(automationBridge ? { automationBridge } : {}),
  });
}
