import express, { type Request, type Response } from 'express';

import { getConnection } from '@/modules/database/index.js';
import { asyncHandler } from '@/shared/utils.js';

import {
  OIDC_REDIRECT_PATH,
  mergeOidcConfig,
  oidcEnforcing,
  publicOidcConfig,
  readOidcConfig,
  validateOidcConfig,
  writeOidcConfig,
  type OidcConfig,
} from './oidc.config.js';
import { clientAddress, createOidcGate, localAccessAdmits, noAuthEnabled } from './oidc.middleware.js';
import {
  buildAuthorizeUrl,
  buildEndSessionUrl,
  completeSignIn,
  createTransaction,
  discoverOidc,
  identityRejection,
} from './oidc.provider.js';
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  TRANSACTION_COOKIE,
  clearedCookie,
  cookieAttributes,
  readSession,
  readTransaction,
  seal,
  serializeCookie,
  type OidcSession,
} from './oidc.sessions.js';

/**
 * A deliberately high ceiling on sign-in traffic. Only the endpoints that make
 * the server talk to the provider are counted: a human starts a handful of
 * sign-ins per session, so this blocks a loop without being felt. Audio and
 * agent endpoints are not throttled here - their providers meter them.
 */
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_PER_WINDOW = 120;
const authAttempts = new Map<string, { count: number; resetAt: number }>();

function allowAuthAttempt(request: Request): boolean {
  const now = Date.now();
  const key = clientAddress(request) || 'unknown';
  const entry = authAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    if (authAttempts.size > 5_000) {
      for (const [candidate, value] of authAttempts) {
        if (value.resetAt <= now) authAttempts.delete(candidate);
      }
    }
    authAttempts.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= AUTH_MAX_PER_WINDOW;
}

const ok = (response: Response, data: unknown) => response.json({ success: true, data });
const fail = (response: Response, status: number, code: string, message: string) => response
  .status(status)
  .json({ success: false, error: { code, message } });

const text = (value: unknown, limit = 512): string => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => text(entry, 320)).filter(Boolean);
  if (typeof value === 'string') return value.split(/[\s,]+/u).map((entry) => entry.trim()).filter(Boolean);
  return [];
}

function redirectUriFor(request: Request, config: OidcConfig): string {
  if (config.redirectUri) return config.redirectUri;
  return `${request.protocol}://${request.get('host') ?? 'localhost'}${OIDC_REDIRECT_PATH}`;
}

/**
 * A browser's cookie is capped at 4 KB, and a dropped `Set-Cookie` would mean a
 * sign-in that silently did not happen - worse than losing the logout hint. An
 * id_token over this limit is left out and logout falls back to `client_id`.
 */
const ID_TOKEN_COOKIE_LIMIT = 2048;

/**
 * Where the provider sends the browser back after ending its own session. The
 * app root of the same origin the sign-in callback is registered under, so a
 * deployment on a subpath returns to the app rather than to the proxy root.
 */
function postLogoutRedirectUriFor(request: Request, config: OidcConfig): string {
  const callback = redirectUriFor(request, config);
  if (callback.endsWith(OIDC_REDIRECT_PATH)) return `${callback.slice(0, -OIDC_REDIRECT_PATH.length)}/`;
  return `${request.protocol}://${request.get('host') ?? 'localhost'}/`;
}

/**
 * The provider's logout endpoint, or `null` when it has none. Discovery can fail
 * at that moment (the app is being signed out because something is wrong), so a
 * failure falls back to the app: the local session is cleared either way, and a
 * browser stuck on an error would hide that.
 */
async function providerLogoutUrl(request: Request, session: OidcSession | null): Promise<string | null> {
  const config = readOidcConfig();
  if (!oidcEnforcing(config)) return null;
  try {
    const discovery = await discoverOidc(config.issuer);
    return buildEndSessionUrl(config, discovery, {
      ...(session?.idToken ? { idToken: session.idToken } : {}),
      postLogoutRedirectUri: postLogoutRedirectUriFor(request, config),
    });
  } catch {
    return null;
  }
}

const clearedSessionCookies = (request: Request): string[] => [
  clearedCookie(SESSION_COOKIE, request.secure),
  clearedCookie(TRANSACTION_COOKIE, request.secure),
];

/**
 * Local owner row for a provider identity. The email stays the login key, but
 * the provider's display name is what the app and git show, so an account created
 * before names were captured is filled in on the next sign-in.
 */
function ensureOwner(identity: { email: string; name?: string }): { id: number; username: string } {
  const db = getConnection();
  const existing = db.prepare('SELECT id, username, git_name FROM users WHERE username = ? LIMIT 1')
    .get(identity.email) as { id: number; username: string; git_name: string | null } | undefined;
  if (existing) {
    if (!existing.git_name && identity.name) {
      db.prepare('UPDATE users SET git_name = ? WHERE id = ?').run(identity.name, existing.id);
    }
    return { id: existing.id, username: existing.username };
  }
  const created = db.prepare('INSERT INTO users (username, password_hash, git_name) VALUES (?, ?, ?)')
    .run(identity.email, 'oidc:no-password', identity.name ?? null);
  return { id: Number(created.lastInsertRowid), username: identity.email };
}

/**
 * Settings are readable and writable by exactly the clients the sign-in gate
 * already admits without a session: a session holder, or an address the
 * local-access toggle is switched on for (which is how a LAN deployment uses
 * the app at all). Anything else needs a session, so this can never be a way in
 * from outside.
 *
 * The toggle, not the address, is what grants the exception. An earlier version
 * also accepted any private socket here while the gate was challenging it, so a
 * host on the same network could post `{"enabled":false}` and switch sign-in
 * off for everyone without ever signing in. With the toggle off, that private
 * address branch is gone and only a session writes settings; with it on, local
 * clients keep the same access they have to the rest of the app.
 *
 * Mirroring the gate matters for more than convenience: a stricter rule here
 * answered 401 to the Settings tab of a client the app had just let in, and the
 * tab rendered its empty defaults, so a configured deployment showed sign-in as
 * switched off.
 */
function requireOwnerWhenEnforced(request: Request, response: Response): boolean {
  const config = readOidcConfig();
  if (!oidcEnforcing(config) || noAuthEnabled()) return true;
  if (readSession(request.headers.cookie)) return true;
  if (localAccessAdmits(request, config)) return true;
  fail(response, 401, 'SIGN_IN_REQUIRED', 'Sign in to change authentication settings.');
  return false;
}

export function createOidcRouter() {
  const router = express.Router();

  router.get('/status', asyncHandler((_request, response) => {
    const config = readOidcConfig();
    ok(response, {
      enabled: config.enabled,
      configured: oidcEnforcing(config),
      issuer: config.issuer,
      localAccess: config.allowLocal,
      // The break-glass switch: a client that already reads this page must not
      // be sent to a provider that sign-in is deliberately not enforcing.
      noAuth: noAuthEnabled(),
      loginUrl: '/api/auth/oidc/start',
    });
  }));

  router.get('/config', asyncHandler((request, response) => {
    if (!requireOwnerWhenEnforced(request, response)) return;
    ok(response, publicOidcConfig(readOidcConfig()));
  }));

  router.put('/config', asyncHandler((request, response) => {
    if (!requireOwnerWhenEnforced(request, response)) return;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const next = mergeOidcConfig({
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      issuer: body.issuer === undefined ? undefined : text(body.issuer, 512),
      clientId: body.clientId === undefined ? undefined : text(body.clientId, 512),
      // An empty string means "keep the stored secret", which the client cannot read.
      clientSecret: typeof body.clientSecret === 'string' && body.clientSecret ? body.clientSecret : undefined,
      scopes: body.scopes === undefined ? undefined : text(body.scopes, 256),
      redirectUri: body.redirectUri === undefined ? undefined : text(body.redirectUri, 512),
      allowedGroups: body.allowedGroups === undefined ? undefined : stringList(body.allowedGroups),
      allowLocal: typeof body.allowLocal === 'boolean' ? body.allowLocal : undefined,
      allowedIps: body.allowedIps === undefined ? undefined : stringList(body.allowedIps),
    });
    const problem = validateOidcConfig(next);
    if (problem) return fail(response, 400, 'OIDC_CONFIG_INVALID', problem);
    writeOidcConfig(next);
    ok(response, publicOidcConfig(next));
  }));

  /** Auto discovery, surfaced to the settings tab before anything is saved. */
  router.post('/discover', asyncHandler(async (request, response) => {
    if (!requireOwnerWhenEnforced(request, response)) return;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const issuer = text(body.issuer, 512) || readOidcConfig().issuer;
    if (!issuer) return fail(response, 400, 'OIDC_ISSUER_REQUIRED', 'Enter an issuer URL first.');
    try {
      const discovery = await discoverOidc(issuer, true);
      return ok(response, discovery);
    } catch (error) {
      return fail(response, 400, 'OIDC_DISCOVERY_FAILED', error instanceof Error ? error.message : 'Discovery failed.');
    }
  }));

  router.get('/start', asyncHandler(async (request, response) => {
    const config = readOidcConfig();
    if (!oidcEnforcing(config)) return fail(response, 404, 'OIDC_DISABLED', 'OIDC sign-in is not configured.');
    if (!allowAuthAttempt(request)) return fail(response, 429, 'TOO_MANY_REQUESTS', 'Too many sign-in attempts. Wait a minute and try again.');
    const discovery = await discoverOidc(config.issuer);
    const redirectUri = redirectUriFor(request, config);
    const transaction = createTransaction(redirectUri);
    const returnTo = text(request.query.returnTo, 2048) || '/';

    response.setHeader('set-cookie', serializeCookie(
      TRANSACTION_COOKIE,
      seal({ ...transaction, returnTo }),
      cookieAttributes(request.secure, 600),
    ));
    return response.redirect(302, buildAuthorizeUrl(config, discovery, transaction, redirectUri));
  }));

  router.get('/callback', asyncHandler(async (request, response) => {
    const config = readOidcConfig();
    if (!oidcEnforcing(config)) return fail(response, 404, 'OIDC_DISABLED', 'OIDC sign-in is not configured.');
    if (!allowAuthAttempt(request)) return fail(response, 429, 'TOO_MANY_REQUESTS', 'Too many sign-in attempts. Wait a minute and try again.');
    const transaction = readTransaction(request.headers.cookie);
    if (!transaction) return fail(response, 400, 'OIDC_STATE_INVALID', 'This sign-in attempt expired. Start again.');
    const error = text(request.query.error, 256);
    if (error) return fail(response, 401, 'OIDC_PROVIDER_ERROR', text(request.query.error_description, 512) || error);
    const state = text(request.query.state, 256);
    const code = text(request.query.code, 4096);
    if (!state || state !== transaction.state) return fail(response, 400, 'OIDC_STATE_INVALID', 'The sign-in state did not match.');
    if (!code) return fail(response, 400, 'OIDC_CODE_MISSING', 'The provider returned no authorization code.');

    const discovery = await discoverOidc(config.issuer);
    let identity: Awaited<ReturnType<typeof completeSignIn>>;
    try {
      identity = await completeSignIn(config, discovery, {
        code,
        redirectUri: transaction.redirectUri,
        codeVerifier: transaction.codeVerifier,
        nonce: transaction.nonce,
      });
    } catch (error) {
      // A refused exchange is the operator's only lead - an unmatched client
      // secret, an unregistered redirect URI, an expired code - so it is
      // reported here instead of surfacing as a bare 500 page.
      const detail = error instanceof Error ? error.message : 'The provider refused the exchange.';
      return fail(response, 401, 'OIDC_SIGN_IN_FAILED', `The provider rejected this sign-in: ${detail}`);
    }
    const rejection = identityRejection(config, identity);
    if (rejection) {
      return fail(response, 403, 'OIDC_IDENTITY_NOT_ALLOWED', `Sign-in is not allowed for ${identity.email}. ${rejection}`);
    }

    const owner = ensureOwner(identity);
    const session = seal({
      sub: identity.sub,
      email: identity.email,
      name: identity.name,
      ...(identity.idToken.length <= ID_TOKEN_COOKIE_LIMIT ? { idToken: identity.idToken } : {}),
      exp: Date.now() + SESSION_TTL_SECONDS * 1000,
    });
    response.setHeader('set-cookie', [
      serializeCookie(SESSION_COOKIE, session, cookieAttributes(request.secure, SESSION_TTL_SECONDS)),
      clearedCookie(TRANSACTION_COOKIE, request.secure),
    ]);
    // Only a same-app path is acceptable: a sealed cookie must never become an
    // open redirect into another origin.
    const destination = transaction.returnTo.startsWith('/') && !transaction.returnTo.startsWith('//')
      ? transaction.returnTo
      : '/';
    return response.redirect(302, destination);
  }));

  /**
   * Signs out of this app and of the provider, and reports where to send the
   * browser to finish the provider's side. Clearing the cookie alone left the
   * provider's SSO session alive, so the next reload signed the same person
   * back in and sign-out appeared to do nothing.
   *
   * `logoutUrl` is null when the provider publishes no end-session endpoint (or
   * discovery is unreachable); the caller then simply reloads.
   */
  router.post('/logout', asyncHandler(async (request, response) => {
    const session = readSession(request.headers.cookie);
    const logoutUrl = await providerLogoutUrl(request, session);
    response.setHeader('set-cookie', clearedSessionCookies(request));
    ok(response, { signedOut: true, logoutUrl });
  }));

  /** The same sign-out as a navigation, so a link can end the whole session. */
  router.get('/logout', asyncHandler(async (request, response) => {
    const session = readSession(request.headers.cookie);
    const logoutUrl = await providerLogoutUrl(request, session);
    response.setHeader('set-cookie', clearedSessionCookies(request));
    // A provider without an end-session endpoint still signed out here; the
    // sign-in page is where that leaves the browser, not the app shell it can
    // no longer load.
    return response.redirect(302, logoutUrl ?? '/login');
  }));

  /**
   * Slide a live session's expiry, so an open tab does not silently lose its
   * cookie after twelve hours. The client beats this while the page is visible
   * and immediately after the machine wakes, which is exactly when a request
   * used to come back 401 and leave the UI half signed in.
   *
   * The claims are re-sealed rather than reissued: nothing about who the caller
   * is changes, and an expired session is refused here like anywhere else, so
   * this can never revive a session the browser had already lost.
   */
  router.post('/refresh', asyncHandler((request, response) => {
    const session = readSession(request.headers.cookie);
    if (!session) return fail(response, 401, 'SIGN_IN_REQUIRED', 'No sign-in session.');
    const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
    const refreshed = seal({
      sub: session.sub,
      email: session.email,
      ...(session.name ? { name: session.name } : {}),
      ...(session.idToken ? { idToken: session.idToken } : {}),
      exp: expiresAt,
    });
    response.setHeader('set-cookie', serializeCookie(
      SESSION_COOKIE,
      refreshed,
      cookieAttributes(request.secure, SESSION_TTL_SECONDS),
    ));
    return ok(response, { expiresAt });
  }));

  /** Who the current cookie belongs to, for the settings tab and the shell. */
  router.get('/session', asyncHandler((request, response) => {
    const session = readSession(request.headers.cookie);
    if (!session) return fail(response, 401, 'SIGN_IN_REQUIRED', 'No sign-in session.');
    return ok(response, { email: session.email, name: session.name ?? '', sub: session.sub, expiresAt: session.exp });
  }));

  return router;
}

export { createOidcGate };
