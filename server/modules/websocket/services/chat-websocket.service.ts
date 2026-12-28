import path from 'node:path';

import type { WebSocket } from 'ws';

import { hasExplicitCredential } from '@/middleware/auth.js';
import { sessionsDb, sessionWorktreesDb } from '@/modules/database/index.js';
import { automationService } from '@/modules/automation/index.js';
import { admitsWithoutSession, oidcEnforcing, readOidcConfig, readSession } from '@/modules/oidc/index.js';
import { grantProjectAlwaysAllow, resolveProjectRunPermissions } from '@/modules/projects/index.js';
import { recordChatActivity } from '@/shared/chat-activity.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { connectedClients, detachSessionSubscriptions, sessionSubscribers, subscribeSession, WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import type { GjcJobProjectionService } from '@/modules/websocket/services/gjc-job-projection.service.js';
import { isChatWorkspace } from '@/shared/chat-workspace.js';
import { getGlobalImageAssetsDir, normalizeImageDescriptors } from '@/shared/image-attachments.js';
import type { DesktopWorkAdmission } from '@/shared/interfaces.js';
import type { AnyRecord, AuthenticatedWebSocketRequest, LLMProvider } from '@/shared/types.js';
import { createNormalizedMessage, parseIncomingJsonObject } from '@/shared/utils.js';

import { isChatRuntimeCommandAllowed } from '../../../../shared/conversationMode.js';
import type { GjcGoalCommand } from '../../../../shared/gjc-goal.js';
import type { SessionWorktreeRuntime, SessionWorktreeRun } from '../../../../shared/session-worktree-protocol.js';

import { readRetryCommand, retryableCommand, saveRetryCommand, readUnsubmittedPrompt, saveUnsubmittedPrompt } from './retry-command.js';
import { handleChatGoal, type GoalSupervisor } from './chat-goal.service.js';

type ProviderSpawnFn = (command: string, options: AnyRecord, writer: unknown) => Promise<unknown>;
type ProviderSpawnResult = Promise<unknown> & { abortHandle?: string; };
type OAuthEvent = { method: 'oauth.phase' | 'oauth.providers.updated' | 'provider.auth.updated'; payload: AnyRecord; };
type OAuthSupervisor = {
  oauthProviders(): Promise<unknown>; oauthStatus(): Promise<unknown>; oauthStart(providerId: string): Promise<unknown>; oauthSubmit(attemptId: string, value: string): Promise<unknown>; oauthCancel(attemptId: string): Promise<unknown>; oauthLogout?(providerId: string): Promise<unknown>; subscribeOAuth(listener: (event: OAuthEvent) => void): () => void;
};
type ChatWebSocketDependencies = {
  desktopRestartAdmission?: DesktopWorkAdmission;
  goalSupervisor?: GoalSupervisor;
  sessionWorktrees?: SessionWorktreeRuntime;
  spawnFns: Record<LLMProvider, ProviderSpawnFn>;
  abortFns: Record<LLMProvider, (providerSessionId: string) => boolean | Promise<boolean>>;
  steerFns?: Partial<Record<LLMProvider, (providerSessionId: string, message: string) => boolean | Promise<boolean>>>;
  resolveToolApproval: (requestId: string, payload: { allow: boolean; always?: boolean; updatedInput?: unknown; message?: string; rememberEntry?: unknown; }) => void;
  getPendingApprovalsForSession: (providerSessionId: string) => unknown[];
  resolveSessionModel?: (provider: LLMProvider, sessionId: string, requestedModel?: string | null, options?: { firstTurn?: boolean }) => Promise<string | undefined>;
  /** Test seam; production reads the project's stored policy. */
  resolveRunPermissions?: (projectPath: string | null | undefined) => Record<string, unknown>;
  /** Test seam; production persists "Always allow" against the project. */
  grantAlwaysAllow?: (projectPath: string, toolName: string) => unknown;
  gjcProjection?: GjcJobProjectionService;
  oauthSupervisor?: OAuthSupervisor;
};
type OAuthAttemptOwner = { attemptId: string; userKey: string; };

const oauthTypes = new Set(['oauth.providers', 'oauth.status', 'oauth.start', 'oauth.submit', 'oauth.cancel', 'oauth.logout']);
let activeOAuthOwner: OAuthAttemptOwner | null = null;

const asRecord = (value: unknown): AnyRecord | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as AnyRecord : null;
const oauthKey = (userId: string | number | null): string => `${typeof userId}:${String(userId)}`;
const ownershipError = (): AnyRecord => ({ ok: false, error: { code: 'oauth_attempt_not_owner', message: 'OAuth request failed.' } });

export function filterImagesToUploadStore(images: unknown, assetsRootOverride?: string): AnyRecord[] {
  const assetRoot = path.resolve(assetsRootOverride ?? getGlobalImageAssetsDir());
  return normalizeImageDescriptors(images).filter(({ path: imagePath }) => {
    const relativePath = path.relative(assetRoot, path.resolve(assetRoot, imagePath));
    const isStoredAsset = relativePath.length > 0
      && !relativePath.startsWith('..')
      && !path.isAbsolute(relativePath)
      && !relativePath.includes(path.sep)
      && !relativePath.includes('/');
    if (!isStoredAsset) console.warn(`[Chat] Dropping image outside the upload store: ${imagePath}`);
    return isStoredAsset;
  });
}

async function defaultResolveSessionModel(provider: LLMProvider, sessionId: string, requestedModel?: string | null, options?: { firstTurn?: boolean }): Promise<string | undefined> {
  const { providerModelsService } = await import('@/modules/providers/index.js');
  return providerModelsService.resolveResumeModel(provider, sessionId, requestedModel, options);
}

function requestUserId(request: AuthenticatedWebSocketRequest | undefined): string | number | null {
  const account = request?.user;
  if (!account) return null;
  if (typeof account.id === 'string' || typeof account.id === 'number') return account.id;
  return typeof account.userId === 'string' || typeof account.userId === 'number' ? account.userId : null;
}

function sendFrame(ws: WebSocket, frame: unknown): void {
  if (ws.readyState === WS_OPEN_STATE) ws.send(JSON.stringify(frame));
}

function protocolFailure(ws: WebSocket, code: string, error: string, sessionId?: string): void {
  sendFrame(ws, { kind: 'protocol_error', code, error, sessionId: sessionId ?? null, timestamp: new Date().toISOString() });
}

/**
 * A failure of a run that has started is one of its events: it is kept for
 * replay and reaches every viewer, while `protocol_error` is lost with the
 * socket that sent the message.
 */
function runFailure(run: NonNullable<ReturnType<typeof chatRunRegistry.getRun>>, code: string | null, message: string): void {
  run.writer.send(createNormalizedMessage({
    kind: 'error', provider: run.provider, sessionId: run.appSessionId, content: message, ...(code ? { code } : {}),
  }));
}

function requiredSessionId(data: AnyRecord): string | null {
  const suppliedSessionId = typeof data.sessionId === 'string' ? data.sessionId.trim() : '';
  return suppliedSessionId || null;
}

function providerRunId(run: NonNullable<ReturnType<typeof chatRunRegistry.getRun>>): string | null {
  if (run.provider === 'gjc') return run.writer.getAbortHandle() ?? run.providerSessionId;
  return run.providerSessionId ?? run.writer.getAbortHandle();
}

/**
 * The only `chat.send` options a browser contributes.
 *
 * `model` and `images` are handled explicitly below (resolved against the
 * session's pin, filtered to the upload store), and the goal fields are set
 * from the connection's own identity. Everything the runtime takes as policy -
 * `sessionRoot`, `toolNames`, `spawns`, `bashPolicy`, `credential`,
 * `permissions`, `browserBackend`, `cwd`, `projectPath` - comes from the
 * server, so an allowlist is the only shape that stays correct when the worker
 * learns a new option.
 */
const CLIENT_CHAT_OPTION_NAMES: readonly string[] = ['effort', 'sessionSummary', 'retryLastTurn', 'btwHandoff'];

function clientChatOptions(requestOptions: AnyRecord): AnyRecord {
  const accepted: AnyRecord = {};
  for (const name of CLIENT_CHAT_OPTION_NAMES) {
    if (requestOptions[name] !== undefined) accepted[name] = requestOptions[name];
  }
  return accepted;
}

/** A model resolver that failed: the run stops instead of using the browser's model. */
const MODEL_UNRESOLVED = Symbol('model-unresolved');

async function resolveRequestedModel(dependencies: ChatWebSocketDependencies, provider: LLMProvider, sessionId: string, requestedModel: string | null, firstTurn: boolean): Promise<string | undefined | typeof MODEL_UNRESOLVED> {
  try {
    return await (dependencies.resolveSessionModel ?? defaultResolveSessionModel)(provider, sessionId, requestedModel, { firstTurn });
  } catch (error) {
    // A resume session's model is pinned. If that pin cannot be read, falling
    // back to the model the browser sent lets a client change the model of a
    // session it is only resuming, so the turn fails instead.
    console.error('[Chat] Failed to resolve the session model', { sessionId, error: error instanceof Error ? error.message : String(error) });
    return MODEL_UNRESOLVED;
  }
}

async function sendChat(
  ws: WebSocket,
  userId: string | number | null,
  data: AnyRecord,
  dependencies: ChatWebSocketDependencies,
  goalCommand?: GjcGoalCommand,
  expectedModel?: string,
  onPromptLifecycle?: (started: boolean) => void,
): Promise<void> {
  let content = typeof data.content === 'string' ? data.content : '';
  if (/^\/(?:login|logout)(?:\s|$)/i.test(content.trim())) {
    protocolFailure(ws, 'LOGIN_UI_REQUIRED', 'Account authentication commands must be completed in the app login dialog.', typeof data.sessionId === 'string' ? data.sessionId : undefined);
    return;
  }

  const sessionId = requiredSessionId(data);
  if (!sessionId) {
    protocolFailure(ws, 'SESSION_ID_REQUIRED', 'chat.send requires a sessionId.');
    return;
  }
  const storedSession = sessionsDb.getSessionById(sessionId);
  if (!storedSession) {
    protocolFailure(ws, 'SESSION_NOT_FOUND', `Session "${sessionId}" was not found. Create it via POST /api/providers/sessions first.`, sessionId);
    return;
  }

  const requestOptions = (data.options ?? {}) as AnyRecord;
  const savedCommand = requestOptions.retryLastTurn === true ? readRetryCommand(sessionId) : null;
  const unsubmittedPrompt = requestOptions.retryLastTurn === true && !savedCommand ? readUnsubmittedPrompt(sessionId) : null;
  // Server-confirmed recovery outranks a browser hint derived from an older
  // visible user row after reconnect (the unsubmitted prompt is not in JSONL).
  const retryCommand = requestOptions.retryLastTurn === true
    ? savedCommand ?? (unsubmittedPrompt ? null : retryableCommand(requestOptions.retryCommand)) : null;
  if (retryCommand) content = retryCommand;
  else if (unsubmittedPrompt) content = unsubmittedPrompt.content;
  const chatMode = isChatWorkspace(storedSession.project_path);
  if (chatMode && (goalCommand || !isChatRuntimeCommandAllowed(content))) {
    protocolFailure(ws, 'CHAT_MODE_COMMAND_DISABLED', 'This command is available in Code mode only.', sessionId);
    return;
  }
  const provider = storedSession.provider as LLMProvider;
  const spawn = dependencies.spawnFns[provider];
  if (!spawn) {
    protocolFailure(ws, 'UNSUPPORTED_PROVIDER', `Provider "${provider}" is not available.`, sessionId);
    return;
  }
  if (sessionWorktreesDb.get(sessionId) && !dependencies.sessionWorktrees) {
    protocolFailure(ws, 'SESSION_WORKTREES_UNAVAILABLE', 'Session worktree execution is unavailable.', sessionId);
    return;
  }
  const run = chatRunRegistry.startRun({ appSessionId: sessionId, provider, providerSessionId: storedSession.provider_session_id, connection: ws, userId });
  if (!run) {
    protocolFailure(ws, 'RUN_IN_PROGRESS', `Session "${sessionId}" already has a run in progress.`, sessionId);
    return;
  }

  run.pendingDispatch = true;
  const commandIntent = retryableCommand(content);
  saveRetryCommand(sessionId, commandIntent);

  const images = filterImagesToUploadStore(unsubmittedPrompt?.images ?? requestOptions.images);
  if (requestOptions.retryLastTurn !== true) saveUnsubmittedPrompt(sessionId, null);
  // Keep the exact original request, including uploaded images, only when the
  // worker confirms it never called prompt(). A started turn clears recovery
  // before any retry can duplicate its user message or completed tool work.
  run.writer.setPromptLifecycleHandler(started => {
    if (chatRunRegistry.getRun(sessionId) !== run) return;
    if (onPromptLifecycle) {
      // Scheduled turns track admission in their own durable store; never
      // mirror a failed pre-prompt scheduled attempt into unsubmittedPrompt.
      onPromptLifecycle(started);
      return;
    }
    if (started) saveUnsubmittedPrompt(sessionId, null);
    else if (content.trim() && !content.trimStart().startsWith('/') && !goalCommand && !requestOptions.btwHandoff) {
      saveUnsubmittedPrompt(sessionId, { content, images, freshSession: unsubmittedPrompt?.freshSession === true || !storedSession.provider_session_id });
    }
  });

  const requestedModel = typeof requestOptions.model === 'string' ? requestOptions.model : null;
  // A session with no provider id yet is on its first turn: an explicit model
  // chosen for it becomes its pin (see resolveResumeModel).
  const model = await resolveRequestedModel(dependencies, provider, sessionId, requestedModel, !storedSession.provider_session_id);
  if (run.status !== 'running') return;
  if (model === MODEL_UNRESOLVED) {
    runFailure(run, 'MODEL_UNAVAILABLE', 'The session model could not be resolved.');
    chatRunRegistry.completeRunIfCurrent(run, { exitCode: 1 });
    return;
  }
  if (expectedModel && model !== expectedModel) {
    runFailure(run, 'SCHEDULE_MODEL_CHANGED', 'The session model changed after the message was scheduled.');
    chatRunRegistry.completeRunIfCurrent(run, { exitCode: 1 });
    return;
  }
  // Everything else about the run - the permission policy, the session root,
  // the tool set, the credential, the bash policy, the spawn policy - is server
  // policy read from the project and the stored session. The browser only
  // contributes the few UI choices below; anything else it sends is dropped.
  const acceptedOptions = clientChatOptions(requestOptions);
  if (retryCommand || unsubmittedPrompt) acceptedOptions.retryLastTurn = false;

  const options: AnyRecord = {
    ...acceptedOptions,
    ...(!chatMode && dependencies.goalSupervisor && userId !== null && requestOptions.goalUiVersion === 1 ? { goalUiVersion: 1 } : {}),
    ...(userId !== null ? { goalOwner: `${typeof userId}:${userId}` } : {}),
    ...(goalCommand ? { goalCommand, goalUiVersion: 1 } : {}),
    ...(model ? { model } : {}),
    images,
    sessionId: unsubmittedPrompt?.freshSession ? undefined : storedSession.provider_session_id ?? undefined,
    resume: !unsubmittedPrompt?.freshSession && Boolean(storedSession.provider_session_id),
    cwd: storedSession.project_path ?? undefined,
    projectPath: storedSession.project_path ?? undefined,
    permissions: (dependencies.resolveRunPermissions ?? resolveProjectRunPermissions)(storedSession.project_path),
  };

  run.pendingDispatch = false;
  let worktreeRun: SessionWorktreeRun | null | undefined = null;

  try {
    worktreeRun = provider === 'gjc' ? dependencies.sessionWorktrees?.prepare(sessionId) : null;
    if (worktreeRun) run.writer.setAbortHandle(worktreeRun.abortHandle);
    if (worktreeRun) {
      await worktreeRun.run(content, options, run.writer);
      return;
    }
    const providerRun = spawn(content, options, run.writer);
    if (provider === 'gjc') {
      const handle = (providerRun as ProviderSpawnResult).abortHandle;
      if (handle) run.writer.setAbortHandle(handle);
    }
    await providerRun;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Chat] Provider runtime "${provider}" failed`, { sessionId, error: message });
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null;
    if (run.status === 'running') runFailure(run, code, message);
    // A run that already passed its terminal `complete` reported the failure
    // itself (GJC forwards `error` + `complete` before rejecting), so a second
    // bubble here is the same failure rendered twice in the transcript. The
    // console line above keeps the rejection visible server-side either way.
  } finally {
    chatRunRegistry.completeRunIfCurrent(run, { exitCode: worktreeRun?.aborted ? 0 : 1, ...(worktreeRun?.aborted ? { aborted: true } : {}) });
    if (commandIntent) {
      const terminal = [...run.events].reverse().find(event => event.kind === 'complete');
      if (terminal?.exitCode === 0 && terminal.aborted !== true && readRetryCommand(sessionId) === commandIntent) saveRetryCommand(sessionId, null);
    }
    worktreeRun?.dispose();
  }
}

// A steer is answered once, but the socket that asked may be gone by then: a
// phone suspends its tab, or auto-compaction holds the admission for a while.
// Keep recent answers so a returning client can settle its own request instead
// of showing a delivered message as still queued.
const MAX_STEER_RESULTS = 200;
const steerResults = new Map<string, AnyRecord>();
const steerResultKey = (sessionId: string, requestId: string): string => JSON.stringify([sessionId, requestId]);

function rememberSteerResult(sessionId: string, requestId: string, frame: AnyRecord): void {
  steerResults.set(steerResultKey(sessionId, requestId), frame);
  if (steerResults.size <= MAX_STEER_RESULTS) return;
  const oldest = steerResults.keys().next().value;
  if (oldest !== undefined) steerResults.delete(oldest);
}

async function steerChat(ws: WebSocket, data: AnyRecord, dependencies: ChatWebSocketDependencies): Promise<void> {
  const sessionId = requiredSessionId(data);
  if (!sessionId) {
    protocolFailure(ws, 'SESSION_ID_REQUIRED', 'chat.steer requires a sessionId.');
    return;
  }
  const content = typeof data.content === 'string' ? data.content : '';
  if (!content.trim()) {
    protocolFailure(ws, 'CONTENT_REQUIRED', 'chat.steer requires content.', sessionId);
    return;
  }

  const run = chatRunRegistry.getRun(sessionId);
  const destination = run ? providerRunId(run) : null;
  const steer = run ? dependencies.steerFns?.[run.provider] : undefined;
  let steered = false;
  let reason: 'steered' | 'no-run' | 'not-running' | 'unsupported' | 'refused' | 'failed' = 'no-run';
  if (!run) reason = 'no-run';
  else if (run.status !== 'running') reason = 'not-running';
  else if (!steer || !destination) reason = 'unsupported';
  else try {
    steered = Boolean(await steer(dependencies.sessionWorktrees?.workerHandle(destination) ?? destination, content));
    reason = steered ? 'steered' : 'refused';
  } catch (error) {
    console.error('[ERROR] chat.steer failed:', error instanceof Error ? error.message : String(error));
    reason = 'failed';
  }
  const requestId = typeof data.requestId === 'string' && data.requestId.length > 0 && data.requestId.length <= 128 ? data.requestId : undefined;
  const frame = { kind: 'chat_steered', sessionId, steered, reason, content, timestamp: new Date().toISOString(), ...(requestId ? { requestId } : {}) };
  sendFrame(ws, frame);
  if (!requestId) return;
  rememberSteerResult(sessionId, requestId, frame);
  // The client may already have reconnected while the runtime was deciding.
  for (const connection of sessionSubscribers.get(sessionId) ?? []) {
    if (connection !== ws && connection.readyState === WS_OPEN_STATE) connection.send(JSON.stringify(frame));
  }
}

async function abortChat(ws: WebSocket, data: AnyRecord, dependencies: ChatWebSocketDependencies): Promise<void> {
  const sessionId = requiredSessionId(data);
  if (!sessionId) {
    protocolFailure(ws, 'SESSION_ID_REQUIRED', 'chat.abort requires a sessionId.');
    return;
  }
  const run = chatRunRegistry.getRun(sessionId);
  if (!run || run.status !== 'running') {
    protocolFailure(ws, 'NO_ACTIVE_RUN', `Session "${sessionId}" has no active run.`, sessionId);
    return;
  }

  if (run.pendingDispatch === true) {
    run.writer.send({ kind: 'status', text: 'prompt_not_started' });
    chatRunRegistry.completeRunIfCurrent(run, { exitCode: 0, aborted: true });
    return;
  }

  let succeeded = false;
  try {
    const abort = dependencies.abortFns[run.provider];
    const destination = providerRunId(run);
    if (destination) {
      const worktreeAborted = await dependencies.sessionWorktrees?.abort(destination);
      if (worktreeAborted != null) succeeded = worktreeAborted;
      else if (abort) succeeded = Boolean(await abort(destination));
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null;
    if (run.provider === 'gjc' && code) {
      protocolFailure(ws, code, error instanceof Error ? error.message : String(error), sessionId);
      return;
    }
    throw error;
  }

  if (!succeeded && run.provider === 'gjc') {
    protocolFailure(ws, 'ABORT_FAILED', `Session "${sessionId}" could not be aborted.`, sessionId);
    return;
  }
  chatRunRegistry.completeRunIfCurrent(run, { exitCode: succeeded ? 0 : 1, aborted: true });
}

function subscribeChat(ws: WebSocket, data: AnyRecord, dependencies: ChatWebSocketDependencies): void {
  const subscriptions = Array.isArray(data.sessions) ? data.sessions : [];
  for (const subscription of subscriptions) {
    const request = asRecord(subscription);
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
    if (!request || !sessionId) continue;
    // Remember the watch so a turn the server starts on its own can reach this tab.
    subscribeSession(sessionId, ws);

    const rawSequence = request.lastSeq;
    const lastSeq = typeof rawSequence === 'number' && Number.isSafeInteger(rawSequence) && rawSequence >= 0 ? rawSequence : 0;
    const run = chatRunRegistry.getRun(sessionId);
    const isProcessing = chatRunRegistry.isProcessing(sessionId);
    // A completed run is retained briefly so a client that reconnects with a
    // cursor can receive the terminal frames it missed. A fresh page has no
    // cursor and reconciles from the transcript instead of replaying the run.
    const replayable = isProcessing || (run?.status === 'completed' && lastSeq > 0);
    if (isProcessing) chatRunRegistry.attachConnection(sessionId, ws);

    const approvalScope = run?.provider === 'gjc' ? run.appSessionId : run?.providerSessionId;
    const pendingPermissions = (approvalScope ? dependencies.getPendingApprovalsForSession(approvalScope) : []).map((approval) => {
      const record = asRecord(approval);
      return record ? { ...record, sessionId } : approval;
    });
    sendFrame(ws, { kind: 'chat_subscribed', sessionId, isProcessing, replayGeneration: run?.replayGeneration ?? null, lastSeq: run?.lastSeq ?? 0, pendingPermissions, timestamp: new Date().toISOString() });
    if (replayable) {
      for (const event of chatRunRegistry.replayEvents(sessionId, lastSeq, request.replayGeneration)) sendFrame(ws, event);
    }
    const pendingSteers: unknown[] = Array.isArray(request.pendingSteers) ? request.pendingSteers.slice(0, MAX_STEER_RESULTS) : [];
    for (const requestId of pendingSteers) {
      const result = typeof requestId === 'string' ? steerResults.get(steerResultKey(sessionId, requestId)) : undefined;
      if (result) sendFrame(ws, result);
    }
  }
}

function permissionResponse(data: AnyRecord, dependencies: ChatWebSocketDependencies): void {
  if (typeof data.requestId !== 'string' || !data.requestId.length) return;
  const pending = chatRunRegistry.resolvePendingApproval(data.requestId);
  const allow = data.allow === true;
  // "Always" rides with both answers: allow_always persists a project rule,
  // reject_always only tells the run to stop asking - a permanent deny list
  // is not something the browser gets to write.
  let always = data.always === true;
  if (allow && always && pending?.toolName) {
    // "Always allow" is remembered for the project before the reply reaches
    // the worker, so a second device (or the next run) never sees the card.
    const projectPath = sessionsDb.getSessionById(pending.appSessionId)?.project_path;
    if (projectPath) {
      try {
        (dependencies.grantAlwaysAllow ?? grantProjectAlwaysAllow)(projectPath, pending.toolName);
      } catch (error) {
        // The rule was not stored, so this answer is a one-shot allow and the
        // user is told. Passing `always` on anyway would let the worker stop
        // asking for a permission the project never recorded.
        console.error('[Chat] Failed to persist always-allow', { projectPath, toolName: pending.toolName, error: error instanceof Error ? error.message : String(error) });
        always = false;
        chatRunRegistry.getRun(pending.appSessionId)?.writer.send({
          kind: 'permission_always_failed',
          requestId: data.requestId,
          sessionId: pending.appSessionId,
          toolName: pending.toolName,
          message: 'The tool ran once, but "Always allow" could not be saved for this project.',
        });
      }
    }
  }
  dependencies.resolveToolApproval(data.requestId, {
    allow,
    ...(always ? { always: true } : {}),
    updatedInput: data.updatedInput,
    message: typeof data.message === 'string' ? data.message : undefined,
    rememberEntry: data.rememberEntry,
  });
  // The answering tab drops its card itself; every other viewer of the run
  // learns here that the question is closed, or it would keep asking.
  if (pending) chatRunRegistry.getRun(pending.appSessionId)?.writer.send({ kind: 'permission_cancelled', requestId: data.requestId });
}

function responseAttemptId(response: unknown): string | null {
  const result = asRecord(asRecord(response)?.result);
  return typeof result?.attemptId === 'string' ? result.attemptId : null;
}

async function oauthRequest(
  ws: WebSocket,
  userId: string | number | null,
  type: string,
  data: AnyRecord,
  oauth: OAuthSupervisor,
  onStartOwned?: (attemptId: string) => void,
): Promise<void> {
  const userKey = oauthKey(userId);
  const wantedAttemptId = typeof data.attemptId === 'string' ? data.attemptId : '';
  const requiresOwnership = type === 'oauth.submit' || type === 'oauth.cancel';
  if (requiresOwnership && (activeOAuthOwner?.attemptId !== wantedAttemptId || activeOAuthOwner?.userKey !== userKey)) {
    sendFrame(ws, { kind: type, payload: ownershipError() });
    return;
  }

  const requestOperations: Record<string, () => Promise<unknown>> = {
    'oauth.providers': () => oauth.oauthProviders(),
    'oauth.status': () => oauth.oauthStatus(),
    'oauth.start': () => oauth.oauthStart(typeof data.providerId === 'string' ? data.providerId : ''),
    'oauth.submit': () => oauth.oauthSubmit(wantedAttemptId, typeof data.value === 'string' ? data.value : ''),
    'oauth.cancel': () => oauth.oauthCancel(wantedAttemptId),
    'oauth.logout': () => oauth.oauthLogout?.(typeof data.providerId === 'string' ? data.providerId : '') ?? Promise.resolve({ ok: false, error: { code: 'oauth_unavailable', message: 'Provider sign-out is unavailable.' } }),
  };
  let response = await requestOperations[type]!();
  let startedAttemptId: string | null = null;
  if (type === 'oauth.start') {
    const attemptId = responseAttemptId(response);
    if (attemptId) {
      activeOAuthOwner = { attemptId, userKey };
      startedAttemptId = attemptId;
    }
  } else if (type === 'oauth.status') {
    const payload = asRecord(response);
    const result = asRecord(payload?.result);
    const attempt = asRecord(result?.attempt);
    if (attempt && (activeOAuthOwner?.attemptId !== attempt.attemptId || activeOAuthOwner?.userKey !== userKey)) {
      response = { ...payload, result: { ...result, attempt: undefined } };
    }
  }
  sendFrame(ws, { kind: type, payload: response });
  if (startedAttemptId) onStartOwned?.(startedAttemptId);
}

/**
 * Starts a turn for a session with no browser attached, for a Telegram reply.
 * The chat pipeline resolves the model, policy and session worktree; a silent
 * connection reuses that one path instead of growing a second spawn path that
 * would drift from it. Frames still reach subscribed tabs through the registry.
 */
export function createHeadlessChatTurn(
  dependencies: ChatWebSocketDependencies,
): (sessionId: string, content: string, userId: string | number | null) => Promise<void> {
  const connection = { readyState: WS_OPEN_STATE, send() {} } as unknown as WebSocket;
  return (sessionId, content, userId) => sendChat(connection, userId, { sessionId, content }, dependencies);
}

/** Run a scheduled turn through the same admission and server policy as a user turn. */
export function createScheduledChatTurn(dependencies: ChatWebSocketDependencies) {
  return async (
    sessionId: string,
    content: string,
    userId: number,
    model: string,
    effort: string,
    images?: AnyRecord[],
    onAdmitted?: () => void,
  ): Promise<'completed' | 'failed' | 'uncertain' | 'busy'> => {
    let outcome: 'completed' | 'failed' | 'uncertain' | 'busy' = 'uncertain';
    let promptStarted = false;
    let promptNotStarted = false;
    const connection = { readyState: WS_OPEN_STATE, send(raw: string) {
      const frame = JSON.parse(raw) as AnyRecord;
      if (frame.kind === 'protocol_error') {
        if (!promptStarted) outcome = frame.code === 'RUN_IN_PROGRESS' ? 'busy' : 'failed';
      } else if (frame.kind === 'complete' && outcome === 'uncertain') {
        // Once the prompt was admitted into the transcript, a later turn failure
        // (such as a rate limit or user abort) belongs to that run, not the queue.
        outcome = promptStarted || (frame.exitCode === 0 && !frame.aborted) ? 'completed' : 'failed';
      }
    } } as unknown as WebSocket;
    const release = dependencies.desktopRestartAdmission?.enter('schedule:dispatch');
    try {
      await sendChat(
        connection,
        userId,
        {
          sessionId,
          content,
          options: {
            ...(model ? { model } : {}),
            effort,
            ...(images?.length ? { images } : {}),
          },
        },
        dependencies,
        undefined,
        model || undefined,
        (started) => {
          if (started) {
            promptStarted = true;
            outcome = 'completed';
            onAdmitted?.();
          } else {
            promptNotStarted = true;
            if (!promptStarted && outcome === 'uncertain') outcome = 'failed';
          }
        },
      );
      if (promptStarted) return 'completed';
      if (promptNotStarted && outcome === 'uncertain') return 'failed';
      return outcome;
    } catch {
      return promptStarted ? 'completed' : outcome;
    } finally { release?.(); }
  };
}

export function handleChatConnection(ws: WebSocket, request: AuthenticatedWebSocketRequest, dependencies: ChatWebSocketDependencies): void {
  console.log('[INFO] Chat WebSocket connected');
  connectedClients.add(ws);

  const userId = requestUserId(request);
  const rememberDesktopOwner = (sessionId: unknown) => {
    if (typeof sessionId !== 'string') return;
    const config = readOidcConfig();
    const session = oidcEnforcing(config) ? readSession(request.headers.cookie) : null;
    const nativeDeviceId = session?.desktopDeviceId;
    const trustedNative = nativeDeviceId && session?.sub
      && automationService.remoteDevices.isOidcOwner(nativeDeviceId, { issuer: config.issuer, sub: session.sub });
    automationService.rememberComputerSessionOwner(sessionId, session?.sub && (session.idToken || trustedNative)
      ? { issuer: config.issuer, sub: session.sub, expiresAt: session.exp, ...(nativeDeviceId && !session.idToken ? { deviceId: nativeDeviceId } : {}) }
      : null);
  };
  const userKey = oauthKey(userId);
  // The worker can emit awaiting_browser/awaiting_input while oauth.start is
  // still in flight. Before its response identifies the owner those events
  // fail the ownership filter; keep the newest one for the initiating socket.
  let startingOAuth = false;
  const earlyOAuthPhases = new Map<string, OAuthEvent>();
  const unsubscribe = dependencies.oauthSupervisor?.subscribeOAuth((event) => {
    const eventAttemptId = typeof event.payload.attemptId === 'string' ? event.payload.attemptId : '';
    if (event.method === 'oauth.phase' && (activeOAuthOwner?.attemptId !== eventAttemptId || activeOAuthOwner?.userKey !== userKey)) {
      if (startingOAuth && eventAttemptId) {
        // A separate user's login may also emit events while this start is
        // pending; buffer by ID and replay only the returned attempt.
        if (earlyOAuthPhases.size >= 4 && !earlyOAuthPhases.has(eventAttemptId)) {
          earlyOAuthPhases.delete(earlyOAuthPhases.keys().next().value!);
        }
        earlyOAuthPhases.set(eventAttemptId, event);
      }
      return;
    }
    sendFrame(ws, { kind: event.method, payload: event.payload });
  }) ?? (() => {});
  const chatHandlers: Record<string, (data: AnyRecord) => Promise<void> | void> = {
    'chat.goal': async (data) => {
      rememberDesktopOwner(data.sessionId);
      if (typeof data.requestId !== 'string' || !data.requestId || data.requestId.length > 120) return protocolFailure(ws, 'INVALID_GOAL_REQUEST', 'A goal request ID is required.');
      try {
        if (!dependencies.goalSupervisor) throw new Error('Goal controls are unavailable on this server.');
        const result = await handleChatGoal(userId, data, dependencies.goalSupervisor, async (sessionId, command) => {
          // Run ownership remains in the existing chat pipeline; controls do
          // not introduce a second execution loop or background task system.
          const release = dependencies.desktopRestartAdmission?.enter('ws:goal-continuation');
          void sendChat(ws, userId, {
            sessionId,
            content: command.operation === 'create' ? `Goal: ${command.objective}` : `Goal: ${command.operation}`,
            options: { model: 'default', goalUiVersion: 1 },
          }, dependencies, command).catch((error) => protocolFailure(ws, 'GOAL_RUN_FAILED', error instanceof Error ? error.message : 'Goal run failed.', sessionId)).finally(() => release?.());
          subscribeChat(ws, { sessions: [{ sessionId, lastSeq: 0 }] }, dependencies);
        }, dependencies.sessionWorktrees);
        sendFrame(ws, { kind: 'chat_goal', sessionId: data.sessionId, requestId: data.requestId, result });
      } catch (error) {
        sendFrame(ws, { kind: 'chat_goal', sessionId: data.sessionId, requestId: data.requestId, error: error instanceof Error ? error.message : 'Goal control failed.' });
      }
    },
    'chat.send': (data) => { rememberDesktopOwner(data.sessionId); recordChatActivity(); return sendChat(ws, userId, data, dependencies); },
    'chat.abort': (data) => abortChat(ws, data, dependencies),
    'chat.steer': (data) => { recordChatActivity(); return steerChat(ws, data, dependencies); },
    'chat.subscribe': (data) => subscribeChat(ws, data, dependencies),
    'chat.permission-response': (data) => permissionResponse(data, dependencies),
  };

  ws.on('message', async (raw) => {
    let release: (() => void) | undefined;
    try {
      // A websocket upgrade authenticates once. An installation can be
      // revoked and an OIDC session can expire while its socket remains open,
      // so repeat the gate before any projection, subscription, or action.
      // Explicit deployment API keys and intentionally open LAN access retain
      // their preexisting semantics; only cookie-granted sockets expire.
      if (request.headers && !admitsWithoutSession(request)
        && !hasExplicitCredential(request)
        && !readSession(request.headers.cookie)) {
        ws.close(1008, 'sign-in-required');
        return;
      }
      const data = parseIncomingJsonObject(raw);
      if (!data) throw new Error('Invalid websocket payload');
      const type = typeof data.type === 'string' ? data.type : '';
      const admission = dependencies.desktopRestartAdmission;
      // In-memory replay/status does not spawn work. Every other dispatch is
      // acquired before projection/model/goal/OAuth's first asynchronous step.
      if (admission && type !== 'chat.subscribe') {
        const ownsRun = typeof data.sessionId === 'string' && chatRunRegistry.isProcessing(data.sessionId);
        const ownsApproval = typeof data.requestId === 'string' && chatRunRegistry.getPendingApproval(data.requestId) !== null;
        // OAuth's UI owner can outlive the actual attempt/worker. Its current
        // submit/cancel API may lazily spawn a worker, so it is not yet a
        // proven owned-completion path and must use normal admission.
        const completion = (type === 'chat.abort' && ownsRun)
          || (type === 'chat.permission-response' && ownsApproval);
        release = completion ? admission.enterCompletion('ws:owned-completion') : admission.enter('ws:dispatch');
      }
      if (await dependencies.gjcProjection?.handle(ws, data)) return;

      if (type.startsWith('oauth.')) {
        if (!oauthTypes.has(type)) protocolFailure(ws, 'UNKNOWN_MESSAGE_TYPE', `Unknown message type "${type}".`);
        else if (!dependencies.oauthSupervisor) protocolFailure(ws, 'OAUTH_UNAVAILABLE', 'App sign-in is unavailable.');
        else if (type === 'oauth.start') {
          startingOAuth = true;
          earlyOAuthPhases.clear();
          try {
            await oauthRequest(ws, userId, type, data, dependencies.oauthSupervisor, (attemptId) => {
              const earlyOAuthPhase = earlyOAuthPhases.get(attemptId);
              if (earlyOAuthPhase) {
                sendFrame(ws, { kind: earlyOAuthPhase.method, payload: earlyOAuthPhase.payload });
              }
            });
          } finally {
            startingOAuth = false;
            earlyOAuthPhases.clear();
          }
        } else await oauthRequest(ws, userId, type, data, dependencies.oauthSupervisor);
        return;
      }

      const handler = chatHandlers[type];
      if (handler) await handler(data);
      else protocolFailure(ws, 'UNKNOWN_MESSAGE_TYPE', `Unknown message type "${type}".`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error && typeof error === 'object' && 'code' in error && error.code === 'DESKTOP_RESTART_FENCED') {
        protocolFailure(ws, 'DESKTOP_RESTART_FENCED', 'Desktop restart is being prepared. Retry this request.');
        return;
      }
      console.error('[ERROR] Chat WebSocket error:', message);
      protocolFailure(ws, 'INTERNAL_ERROR', message);
    } finally {
      release?.();
    }
  });
  ws.on('close', () => {
    console.log('[INFO] Chat client disconnected');
    unsubscribe();
    connectedClients.delete(ws);
    detachSessionSubscriptions(ws);
    chatRunRegistry.detachConnection(ws);
  });
}
