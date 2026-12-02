/**
 * The GJC engine's public surface.
 *
 * Everything else under `server/gjc-*` is the engine's inside. This file is the
 * only part of it the application is allowed to reach, and the list below is
 * therefore the entire contract between the two - a contract that has to survive
 * the engine moving to its own repository.
 *
 * It is deliberately small. Before this existed the application imported four
 * engine modules by path, which made every internal symbol look like part of the
 * interface and left nobody able to say what moving the engine would break. The
 * answer is this file.
 *
 * The fifth thing the application consumes is not importable: the worker is a
 * **process**, spawned by path from `gjc-worker-client.ts`, speaking the protocol
 * specified in `docs/GJC-WORKER-PROTOCOL.md`. That is the boundary that matters
 * most, and it is already the arm's-length one.
 *
 * Adding an export here is a decision about the engine's published API. Reaching
 * around it is a lint error.
 */

// The wire contract. Types and codec, shared by both ends of the worker
// protocol; the normative description is docs/GJC-WORKER-PROTOCOL.md.
export {
  GJC_WORKER_PROTOCOL_VERSION,
  GJC_WORKER_MAX_FRAME_BYTES,
  GjcWorkerNdjsonDecoder,
  GjcWorkerProtocolError,
  GjcWorkerRequestTracker,
  parseGjcWorkerFrame,
  redactGjcWorkerSecrets,
  serializeGjcWorkerFrame,
} from './gjc-worker-protocol.js';
export type {
  GjcBranchedSession,
  GjcWorkerEventFrame,
  GjcWorkerEventMethod,
  GjcWorkerFrame,
  GjcWorkerGlobalEventMethod,
  GjcWorkerRequestFrame,
  GjcWorkerRequestMethod,
  GjcWorkerResponseFrame,
  GjcWorkerResponsePayload,
  JsonObject,
  JsonValue,
} from './gjc-worker-protocol.js';

// A worker that cannot confirm owned cleanup must be reaped before settlement.
export { GJC_CLEANUP_UNCONFIRMED_CODE, GJC_CLEANUP_UNCONFIRMED_MESSAGE } from './gjc-cleanup-error.js';

// Which builtin tools a browser-hosted session may use. The application sends
// this to the worker at session start; the reasons for each decision, and the
// test that keeps the runtime from adding to it, live with the engine.
export { GJC_AGENT_TOOL_NAMES } from './gjc-agent-tools.js';

// The per-project permission policy a run starts with. The application stores
// it and sends it in the session options; the worker enforces it against the
// runtime's permission gate.
export {
  DEFAULT_GJC_PERMISSION_MODE,
  GJC_INVALID_PERMISSIONS_CODE,
  GJC_INVALID_PERMISSIONS_MESSAGE,
  GJC_PERMISSION_MODES,
  GjcRunPermissionsError,
  gjcAutoApprovalNotice,
  gjcAutoApprovalReason,
  isGjcPermissionMode,
  isGjcPermissionToolName,
  parseGjcRunPermissions,
} from './gjc-permission-policy.js';
export type { GjcPermissionMode, GjcRunPermissions } from './gjc-permission-policy.js';

// Windows job-object launch, so a worker and its descendants die with the
// application instead of outliving it.
export {
  createWindowsJobLaunch,
  GJC_WINDOWS_JOB_GUARD_ACK,
  GJC_WINDOWS_JOB_GUARD_READY,
} from './gjc-windows-job.js';

// The fixed failure surface for a run whose model cannot be paired with a
// credential the runtime can use. The worker answers with the code and fixed
// text; the application relays that text instead of the generic failure.
export {
  GJC_MODEL_UNRESOLVED_CODE,
  GJC_MODEL_UNRESOLVED_MESSAGE,
} from './gjc-model-resolution.js';

// The browser backend a run starts with. The application stores the choice
// and sends it in the session options; the worker hands it to the runtime's
// own `browser.backend` setting, so the runtime's Aside routing stays
// authoritative. The ego backend (PoC) is app-owned: the worker keeps the
// runtime on `native`, hides its browser tool and appends the app's own ego
// routing block. Aside remains fail-closed; Ego keeps ordinary chat alive with
// browser work disabled when its CLI is unavailable.
export {
  DEFAULT_GJC_BROWSER_BACKEND,
  GJC_ASIDE_UNAVAILABLE_CODE,
  GJC_ASIDE_UNAVAILABLE_MESSAGE,
  GJC_BROWSER_BACKENDS,
  GJC_EGO_BROWSER_INSTRUCTIONS,
  GJC_EGO_BROWSER_UNAVAILABLE_INSTRUCTIONS,
  EGO_VERSION_MATRIX,
  EGO_EXPECTED_BUNDLE_IDENTIFIER,
  buildGjcEgoBrowserInstructions,
  isEgoSupportedPlatform,
  isGjcBrowserBackend,
  probeEgoBrowserCli,
  probeEgoReadiness,
  quotePosixShellPath,
  testEgoBrowserConnection,
} from './gjc-browser-backend.js';
// What the agent's ego lite browser is doing, read from ego itself. The ego
// backend routes browser work through an external CLI, so the runtime sees
// only an opaque Bash call; ego answers its own space and tab state to any
// process, which is what the app renders. Read-only by construction.
export {
  EGO_ACTIVITY_SCRIPT,
  EGO_ACTIVITY_TOKEN_PREFIX,
  EMPTY_EGO_ACTIVITY,
  buildEgoFrameScript,
  egoActivityToken,
  matchesEgoActivityToken,
  parseEgoActivityOutput,
  parseEgoFrameOutput,
  readEgoActivity,
  readEgoFrame,
  selectEgoActivitySpaces,
} from './gjc-ego-activity.js';
export type {
  EgoActivityExecFile,
  EgoActivityPage,
  EgoActivitySnapshot,
  EgoActivitySpace,
  EgoFrame,
} from './gjc-ego-activity.js';

export type {
  EgoBrowserCliProbe,
  EgoConnectionTestResult,
  EgoExecFile,
  EgoReadinessCheck,
  EgoReadinessCode,
  EgoReadinessProbeOptions,
  EgoReadinessReport,
  GjcBrowserBackend,
} from './gjc-browser-backend.js';

// The command and skill surface the runtime advertises, generated from the
// installed runtime rather than hand-listed.
export { GJC_APP_BUILTIN_COMMANDS, GJC_BUNDLED_SKILLS } from './gjc-command-surface.generated.js';

// Host control's transport. The worker's `host` tool talks to the Docker daemon
// over its socket rather than through the app's HTTP API, so the client, the
// fixed exec verbs and the discovery tables have to travel with the engine. What
// stays with the application is the policy side: the env gate, the capability
// switches, the stored profile and the Settings routes.
export {
  CONTAINER_ACTIONS,
  dockerClient,
  DockerSocketError,
  isArchivePath,
  isContainerAction,
  isContainerName,
  listTarEntries,
  parseExecFrames,
} from './gjc-docker-socket.js';
export type {
  ContainerAction,
  DockerSocketErrorCode,
  ExecResult,
  HostArchive,
  HostArchiveEntry,
  HostContainer,
  HostControlClient,
  HostInfo,
  HostMount,
} from './gjc-docker-socket.js';
export { describeExecVerbs, EXEC_VERBS, findExecVerb } from './gjc-container-exec-verbs.js';
export type { ExecVerb } from './gjc-container-exec-verbs.js';
export { detectHost, HOST_MANAGERS, HOST_PLATFORMS } from './gjc-host-discovery.js';
export type {
  HostManagerDetector,
  HostManagerMatch,
  HostPlatformKind,
  HostPlatformMatch,
  HostProfile,
  HostStack,
} from './gjc-host-discovery.js';
export {
  HOST_CAPABILITIES,
  isHostCapability,
  isRemoteTarget,
  isSshHost,
  isSshUser,
  isTargetPattern,
  matchesHostTarget,
  parseSshHostKey,
  parseSshPort,
  parseSshPrivateKey,
  parseTargets,
  SSH_HOST_KEY_ALGORITHMS,
  SSH_HOST_PATTERN,
  SSH_USER_PATTERN,
} from './gjc-host-control-policy.js';
export type { HostCapability, HostControlRunPolicy, SshHostTarget } from './gjc-host-control-policy.js';

export { runSshCommand } from './gjc-ssh-host.js';
