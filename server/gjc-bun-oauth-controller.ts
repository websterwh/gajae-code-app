import { randomUUID } from 'node:crypto';

import { getOAuthProviders } from '@gajae-code/ai/utils/oauth';
import { ModelRegistry } from '@gajae-code/coding-agent/config/model-registry';
import { AuthStorage } from '@gajae-code/coding-agent/session/auth-storage';

const GJC_OAUTH_SUBMIT_MAX_LENGTH = 16 * 1024;
const GJC_OAUTH_ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000;
const GJC_OAUTH_PROCESSING_TIMEOUT_MS = 90 * 1000;
const GJC_OAUTH_AUTHORIZATION_URL_MAX_LENGTH = 4_096;
type OAuthAuthInfo = { url: string; instructions?: string };
type OAuthPrompt = { message: string; placeholder?: string; allowEmpty?: boolean };

export type GjcOAuthAttemptPhase =
  | 'starting'
  | 'awaiting_browser'
  | 'awaiting_input'
  | 'persisting'
  | 'refreshing'
  | 'completed'
  | 'cancelled'
  | 'timed_out'
  | 'failed';

export type GjcOAuthInputValueKind = 'manual_code' | 'password' | 'prompt';

export type GjcOAuthProviderDescriptor = {
  id: string;
  name: string;
  available: boolean;
  authenticated: boolean;
};

export type GjcOAuthAttempt = {
  attemptId: string;
  providerId: string;
  phase: GjcOAuthAttemptPhase;
  authorizationUrl?: string;
  instruction?: string;
  errorCode?: string;
  expiresAt?: number;
  valueKind?: GjcOAuthInputValueKind;
  promptMessage?: string;
  promptPlaceholder?: string;
  password?: true;
  allowEmpty?: true;
};

export type GjcOAuthEvent =
  | { method: 'oauth.phase'; payload: GjcOAuthAttempt }
  | { method: 'oauth.providers.updated'; payload: { providers: GjcOAuthProviderDescriptor[] } }
  | { method: 'provider.auth.updated'; payload: GjcOAuthProviderDescriptor };

export type GjcBunOAuthControllerOptions = {
  timeoutMs?: number;
  processingTimeoutMs?: number;
};

/** Actual task ownership, not the last phase shown by the login dialog. */
export type GjcOAuthActivitySnapshot = Readonly<{
  generation: string;
  revision: number;
  starting: number;
  running: number;
  settling: number;
  approvals: number;
}>;

type PendingInput = {
  resolve(value: string): void;
  reject(reason: Error): void;
};

type AttemptState = GjcOAuthAttempt & {
  abortController: AbortController;
  input?: PendingInput;
  timeout: ReturnType<typeof setTimeout>;
  taskStarted: boolean;
};

const terminalPhases = new Set<GjcOAuthAttemptPhase>(['completed', 'cancelled', 'timed_out', 'failed']);
const passwordPrompt = /\b(?:password|passphrase|secret|token|(?:api|access)[\s_-]?(?:key|token))\b/i;

class GjcOAuthControllerError extends Error {
  readonly code: string;

  constructor(code: string) {
    super('OAuth request failed.');
    this.name = 'GjcOAuthControllerError';
    this.code = code;
  }
}

function error(code: string): never {
  throw new GjcOAuthControllerError(code);
}

function safeText(value: unknown, maxLength = 8 * 1024): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : undefined;
}

function isPasswordPrompt(prompt: { message: string; placeholder?: string }): boolean {
  return passwordPrompt.test(prompt.message) || (prompt.placeholder !== undefined && passwordPrompt.test(prompt.placeholder));
}

/** Validate a pasted callback before handing it to the SDK, which otherwise
 * silently requests another input for an invalid code or mismatched state. */
function validateManualCode(value: string, authorizationUrl?: string): void {
  const trimmed = value.trim();
  if (!trimmed) error('oauth_callback_invalid');

  let params: URLSearchParams | undefined;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) {
    let url: URL;
    try { url = new URL(trimmed); }
    catch { error('oauth_callback_invalid'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') error('oauth_callback_invalid');
    params = url.searchParams;
  } else if (trimmed.startsWith('?') || /^code=/i.test(trimmed)) {
    params = new URLSearchParams(trimmed.replace(/^\?/, ''));
  }
  if (!params) return; // The SDK accepts a raw authorization code.
  if (!params.get('code')) error('oauth_callback_invalid');
  if (authorizationUrl && params.has('state')) {
    let expectedState: string | null = null;
    try { expectedState = new URL(authorizationUrl).searchParams.get('state'); }
    catch { /* A provider may use an opaque authorization URL. */ }
    if (expectedState && params.get('state') !== expectedState) error('oauth_state_mismatch');
  }
}

/** Owns one canonical AuthStorage login attempt and emits only safe UI state. */
export class GjcBunOAuthController {
  readonly #listeners = new Set<(event: GjcOAuthEvent) => void>();
  readonly #timeoutMs: number;
  readonly #processingTimeoutMs: number;
  readonly #generation = randomUUID();
  #revision = 0;
  // A cancelled attempt may still be persisting credentials or refreshing
  // models while a new attempt owns the dialog. Never transfer these tasks
  // to #lastAttempt or release them on abort/timeout/close notification.
  readonly #tasks = new Set<AttemptState>();
  #active: AttemptState | undefined;
  #loggingOut = false;
  #lastAttempt: AttemptState | undefined;

  constructor(
    private readonly authStorage: AuthStorage,
    private readonly modelRegistry: ModelRegistry,
    options: GjcBunOAuthControllerOptions = {},
  ) {
    const timeoutMs = options.timeoutMs ?? GJC_OAUTH_ATTEMPT_TIMEOUT_MS;
    this.#timeoutMs = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
      ? Math.min(timeoutMs, GJC_OAUTH_ATTEMPT_TIMEOUT_MS)
      : GJC_OAUTH_ATTEMPT_TIMEOUT_MS;
    const processingTimeoutMs = options.processingTimeoutMs ?? GJC_OAUTH_PROCESSING_TIMEOUT_MS;
    this.#processingTimeoutMs = Number.isSafeInteger(processingTimeoutMs) && processingTimeoutMs > 0
      ? Math.min(processingTimeoutMs, GJC_OAUTH_PROCESSING_TIMEOUT_MS)
      : GJC_OAUTH_PROCESSING_TIMEOUT_MS;
  }

  providers(): { providers: GjcOAuthProviderDescriptor[] } {
    return { providers: this.#providerDescriptors() };
  }

  getGeneration(): string {
    return `${this.#generation}:${this.#revision}`;
  }

  /** Pure in-memory read: no auth snapshot, tokens, URLs, inputs or task IDs. */
  snapshotActivity(): GjcOAuthActivitySnapshot {
    let starting = 0;
    let running = 0;
    let settling = 0;
    let approvals = 0;
    for (const attempt of this.#tasks) {
      if (!this.#isActive(attempt)) settling += 1;
      else if (!attempt.taskStarted) starting += 1;
      else running += 1;
      if (attempt.input) approvals += 1;
    }
    return { generation: this.getGeneration(), revision: this.#revision, starting, running, settling, approvals };
  }

  status(): { providers: GjcOAuthProviderDescriptor[]; attempt?: GjcOAuthAttempt } {
    return {
      providers: this.#providerDescriptors(),
      ...(this.#lastAttempt ? { attempt: this.#snapshot(this.#lastAttempt) } : {}),
    };
  }

  start(providerId: string): GjcOAuthAttempt {
    const provider = this.#providerDescriptors().find((candidate) => candidate.id === providerId);
    if (!provider) error('oauth_provider_not_found');
    if (!provider.available) error('oauth_provider_unavailable');
    if (this.#active || this.#loggingOut) error('oauth_attempt_active');

    const attemptId = `oauth-${randomUUID()}`;
    const attempt: AttemptState = {
      attemptId,
      providerId,
      phase: 'starting',
      expiresAt: Date.now() + this.#timeoutMs,
      abortController: new AbortController(),
      timeout: undefined as unknown as ReturnType<typeof setTimeout>,
      taskStarted: false,
    };
    attempt.timeout = setTimeout(() => this.#timeout(attempt), this.#timeoutMs);
    this.#active = attempt;
    this.#lastAttempt = attempt;
    this.#tasks.add(attempt);
    this.#revision += 1;
    this.#emitPhase(attempt);
    void Promise.resolve().then(() => this.#run(attempt));
    return this.#snapshot(attempt);
  }

  async logout(providerId: string): Promise<{ providers: GjcOAuthProviderDescriptor[]; loggedOut: string }> {
    const provider = this.#providerDescriptors().find((candidate) => candidate.id === providerId);
    if (!provider?.authenticated) error('oauth_provider_not_found');
    // A cancelled login can still be saving credentials. Never race it.
    if (this.#tasks.size || this.#loggingOut) error('oauth_attempt_active');
    this.#loggingOut = true;
    this.#revision += 1;
    try {
      await this.authStorage.logout(providerId);
      const providers = this.#providerDescriptors();
      const updated = providers.find((candidate) => candidate.id === providerId);
      if (updated) this.#emit({ method: 'provider.auth.updated', payload: updated });
      this.#emit({ method: 'oauth.providers.updated', payload: { providers } });
      void Promise.resolve().then(() => this.modelRegistry.refresh()).catch(() => {
        // Model discovery cannot hold a successful credential removal open.
      });
      return { providers, loggedOut: providerId };
    } finally {
      this.#loggingOut = false;
      this.#revision += 1;
    }
  }

  submit(attemptId: string, value: string): GjcOAuthAttempt {
    if (value.length > GJC_OAUTH_SUBMIT_MAX_LENGTH) error('oauth_submit_too_large');
    const attempt = this.#matchingAttempt(attemptId);
    if (!this.#isActive(attempt)) error('oauth_attempt_not_active');
    const input = attempt.input;
    if (!input || attempt.phase !== 'awaiting_input') error('oauth_input_not_requested');
    if (attempt.valueKind === 'manual_code') validateManualCode(value, attempt.authorizationUrl);

    attempt.input = undefined;
    this.#revision += 1;
    // The input was accepted. Show processing immediately instead of leaving
    // the browser form visible until a provider chooses to report progress.
    this.#markProcessing(attempt, attempt.valueKind === 'manual_code' || attempt.valueKind === 'password');
    try {
      input.resolve(value);
    } finally {
      value = '';
    }
    return this.#snapshot(attempt);
  }

  cancel(attemptId: string): GjcOAuthAttempt {
    const attempt = this.#matchingAttempt(attemptId);
    if (!this.#isActive(attempt)) error('oauth_attempt_not_active');
    this.#terminate(attempt, 'cancelled');
    return this.#snapshot(attempt);
  }

  subscribe(listener: (event: GjcOAuthEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    if (this.#active) this.#terminate(this.#active, 'cancelled');
    this.#listeners.clear();
  }

  #providerDescriptors(): GjcOAuthProviderDescriptor[] {
    const authenticatedProviderIds = new Set(
      this.authStorage.exportSnapshot().credentials.map((credential: { provider: string }) => credential.provider),
    );
    return getOAuthProviders().map((provider) => ({
      id: provider.id,
      name: provider.name,
      available: provider.available,
      authenticated: authenticatedProviderIds.has(provider.id),
    }));
  }

  #matchingAttempt(attemptId: string): AttemptState {
    const attempt = this.#lastAttempt;
    if (!attempt || attempt.attemptId !== attemptId) error('oauth_attempt_not_found');
    return attempt;
  }

  #isActive(attempt: AttemptState): boolean {
    return this.#active === attempt && !terminalPhases.has(attempt.phase);
  }

  #snapshot(attempt: AttemptState): GjcOAuthAttempt {
    const {
      attemptId,
      providerId,
      phase,
      authorizationUrl,
      instruction,
      errorCode,
      expiresAt,
      valueKind,
      promptMessage,
      promptPlaceholder,
      password,
      allowEmpty,
    } = attempt;
    return {
      attemptId,
      providerId,
      phase,
      ...(authorizationUrl ? { authorizationUrl } : {}),
      ...(instruction ? { instruction } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(valueKind ? { valueKind } : {}),
      ...(promptMessage ? { promptMessage } : {}),
      ...(promptPlaceholder ? { promptPlaceholder } : {}),
      ...(password ? { password } : {}),
      ...(allowEmpty ? { allowEmpty } : {}),
    };
  }

  #emit(event: GjcOAuthEvent): void {
    for (const listener of this.#listeners) {
      try { listener(event); }
      catch { /* A UI observer cannot abandon the underlying login owner. */ }
    }
  }

  #emitPhase(attempt: AttemptState): void {
    this.#emit({ method: 'oauth.phase', payload: this.#snapshot(attempt) });
  }

  #transition(
    attempt: AttemptState,
    phase: GjcOAuthAttemptPhase,
    fields: Partial<Pick<GjcOAuthAttempt, 'authorizationUrl' | 'instruction' | 'errorCode' | 'valueKind' | 'promptMessage' | 'promptPlaceholder' | 'password' | 'allowEmpty'>> = {},
  ): void {
    if (!this.#isActive(attempt) && !terminalPhases.has(phase)) return;
    attempt.phase = phase;
    delete attempt.valueKind;
    delete attempt.promptMessage;
    delete attempt.promptPlaceholder;
    delete attempt.password;
    delete attempt.allowEmpty;
    Object.assign(attempt, fields);
    this.#revision += 1;
    this.#emitPhase(attempt);
  }

  #requestInput(
    attempt: AttemptState,
    valueKind: GjcOAuthInputValueKind,
    fields: { password?: true; promptMessage?: string; promptPlaceholder?: string; allowEmpty?: boolean } = {},
  ): Promise<string> {
    if (!this.#isActive(attempt)) return Promise.reject(new GjcOAuthControllerError('oauth_attempt_not_active'));
    return new Promise((resolve, reject) => {
      attempt.input = { resolve, reject };
      // Register before notifying: a synchronous subscriber may submit/cancel.
      this.#transition(attempt, 'awaiting_input', {
        valueKind,
        ...(fields.password ? { password: true } : {}),
        ...(fields.promptMessage ? { promptMessage: fields.promptMessage } : {}),
        ...(fields.promptPlaceholder ? { promptPlaceholder: fields.promptPlaceholder } : {}),
        ...(fields.allowEmpty ? { allowEmpty: true } : {}),
      });
    });
  }

  #terminate(attempt: AttemptState, phase: Extract<GjcOAuthAttemptPhase, 'cancelled' | 'timed_out'>): void {
    if (!this.#isActive(attempt)) return;
    this.#active = undefined;
    this.#revision += 1;
    clearTimeout(attempt.timeout);
    attempt.abortController.abort();
    const input = attempt.input;
    attempt.input = undefined;
    if (input) this.#revision += 1;
    input?.reject(new GjcOAuthControllerError(phase === 'timed_out' ? 'oauth_timed_out' : 'oauth_cancelled'));
    this.#transition(attempt, phase, { errorCode: phase === 'timed_out' ? 'oauth_timed_out' : 'oauth_cancelled' });
  }

  #timeout(attempt: AttemptState): void {
    this.#terminate(attempt, 'timed_out');
  }

  #markProcessing(attempt: AttemptState, boundProcessing = false): void {
    if (!this.#isActive(attempt)) return;
    // Callback listeners can wait ten minutes for a person to sign in. Once a
    // code has arrived, an unresponsive exchange or credential write should
    // produce a useful timeout within ninety seconds.
    if (boundProcessing && (attempt.expiresAt ?? Infinity) > Date.now() + this.#processingTimeoutMs) {
      attempt.expiresAt = Math.min(attempt.expiresAt ?? Infinity, Date.now() + this.#processingTimeoutMs);
      clearTimeout(attempt.timeout);
      attempt.timeout = setTimeout(() => this.#timeout(attempt), Math.max(1, attempt.expiresAt - Date.now()));
    }
    if (attempt.phase !== 'persisting') this.#transition(attempt, 'persisting');
  }

  async #run(attempt: AttemptState): Promise<void> {
    try {
      // A same-stack cancellation must not start a new login in a microtask.
      if (!this.#isActive(attempt)) return;
      attempt.taskStarted = true;
      this.#revision += 1;
      await this.#runAttempt(attempt);
    } catch {
      if (this.#isActive(attempt)) {
        this.#active = undefined;
        this.#revision += 1;
        clearTimeout(attempt.timeout);
        this.#transition(attempt, 'failed', { errorCode: 'oauth_login_failed' });
      }
    } finally {
      // Only the underlying login/refresh chain reaching settlement releases
      // this task. Neither #terminate nor close is a completion proof.
      this.#tasks.delete(attempt);
      this.#revision += 1;
    }
  }

  async #runAttempt(attempt: AttemptState): Promise<void> {
    try {
      await this.authStorage.login(attempt.providerId, {
        onAuth: (info: OAuthAuthInfo) => {
          if (!this.#isActive(attempt)) return;
          const authorizationUrl = safeText(info.url, GJC_OAUTH_AUTHORIZATION_URL_MAX_LENGTH);
          const instruction = safeText(info.instructions);
          this.#transition(attempt, 'awaiting_browser', {
            ...(authorizationUrl ? { authorizationUrl } : {}),
            ...(instruction ? { instruction } : {}),
          });
        },
        onPrompt: async (prompt: OAuthPrompt) => {
          const password = isPasswordPrompt(prompt);
          return this.#requestInput(attempt, password ? 'password' : 'prompt', {
            ...(password ? { password: true as const } : {}),
            ...(safeText(prompt.message) ? { promptMessage: safeText(prompt.message) } : {}),
            ...(safeText(prompt.placeholder, 512) ? { promptPlaceholder: safeText(prompt.placeholder, 512) } : {}),
            ...(prompt.allowEmpty === true ? { allowEmpty: true } : {}),
          });
        },
        onManualCodeInput: async () => this.#requestInput(attempt, 'manual_code'),
        onProgress: (message: string) => {
          // Startup, device authorization and "waiting for browser" messages
          // may precede minutes of user interaction. Only bound the exchange
          // and credential validation after the provider actually starts them.
          if (!/\b(?:exchanging|validating|verifying|saving)\b/i.test(message)) return;
          // The local callback may win the race against a pending manual-input
          // prompt. Hide the now-obsolete prompt and make a late submit invalid.
          if (attempt.input) {
            const abandoned = attempt.input;
            attempt.input = undefined;
            this.#revision += 1;
            abandoned.reject(new GjcOAuthControllerError('oauth_input_not_requested'));
          }
          this.#markProcessing(attempt, true);
        },
        signal: attempt.abortController.signal,
      });
    } catch (error) {
      if (!this.#isActive(attempt)) return;
      clearTimeout(attempt.timeout);
      this.#active = undefined;
      this.#revision += 1;
      // Map known provider failures to safe, actionable codes; raw upstream
      // errors, including authorization values, never cross the protocol.
      const message = error instanceof Error ? error.message : String(error);
      const errorCode = /state mismatch/i.test(message)
        ? 'oauth_state_mismatch'
        : /OAuth callback port .* unavailable/i.test(message)
          ? 'oauth_callback_port_unavailable'
          : /token exchange failed|token response missing required fields|failed to extract accountid/i.test(message)
            ? 'oauth_token_exchange_failed'
            : 'oauth_login_failed';
      this.#transition(attempt, 'failed', { errorCode });
      return;
    }

    if (!this.#isActive(attempt)) return;
    // AuthStorage.login only resolves after the credentials have been written.
    // Model discovery can be slow or permanently pending; it must never hold
    // the sign-in dialog open or turn a saved login into a failed login.
    clearTimeout(attempt.timeout);
    this.#active = undefined;
    this.#revision += 1;
    attempt.input = undefined;
    delete attempt.instruction;
    this.#transition(attempt, 'completed');
    try {
      const providers = this.#providerDescriptors();
      const provider = providers.find((candidate) => candidate.id === attempt.providerId);
      if (provider) this.#emit({ method: 'provider.auth.updated', payload: provider });
      this.#emit({ method: 'oauth.providers.updated', payload: { providers } });
    } catch { /* A follow-up provider inventory failure cannot undo a saved login. */ }
    void Promise.resolve().then(() => this.modelRegistry.refresh()).catch(() => {
      // An explicit user refresh or the next catalog request can retry.
    });
  }
}
