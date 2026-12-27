import express, { type Request, type Response } from 'express';

import { getConnection } from '@/modules/database/index.js';
import { createAuthAttemptLimiter } from '@/shared/auth-attempt-limiter.js';
import { safeReturnTo } from '@/shared/safe-return-to.js';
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
  completeSignIn,
  createTransaction,
  discoverOidc,
  identityRejection,
} from './oidc.provider.js';
import {
  SESSION_COOKIE,
  TRANSACTION_COOKIE,
  clearedCookie,
  cookieAttributes,
  createSession,
  readSession,
  refreshSession,
  revokeAllSessions,
  revokeSession,
  readTransaction,
  seal,
  serializeCookie,
} from './oidc.sessions.js';
import { createDesktopAuthRouter } from './oidc.desktop.js';
import { finishMobileSignIn, grantMobileSignIn, mobileChallenge, mobileErrorUrl } from './oidc.mobile.js';

/**
 * A deliberately high ceiling on sign-in traffic. Only the endpoints that make
 * the server talk to the provider are counted: a human starts a handful of
 * sign-ins per session, so this blocks a loop without being felt. Audio and
 * agent endpoints are not throttled here - their providers meter them.
 */
const allowAuthAttempt = createAuthAttemptLimiter(5 * 60 * 1000, 120);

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

const clearedSessionCookies = (request: Request): string[] => [
  clearedCookie(SESSION_COOKIE, request.secure),
  clearedCookie(TRANSACTION_COOKIE, request.secure),
];

/**
 * One hidden retry through the provider after a callback that failed only
 * because the local sign-in attempt itself expired or never completed (a
 * stale transaction cookie, a state mismatch, a missing code) - exactly what
 * a slow MFA prompt or a laptop that slept mid-login produces. It is not an
 * answer from the provider about the account, so there is nothing for a
 * person to read or act on; retrying once, silently, is standard practice for
 * an expired authorization request. A second failure in a row stops retrying
 * and shows the real page instead: a provider that is actually misconfigured
 * must not loop forever.
 */
const CALLBACK_RETRY_COOKIE = 'gajae_oidc_cb_retry';
const wantsHtmlNavigation = (request: Request): boolean =>
  request.method === 'GET' && String(request.headers.accept ?? '').includes('text/html');
const hasRetryMarker = (request: Request): boolean =>
  String(request.headers.cookie ?? '').split(';').some((part) => part.trim().startsWith(`${CALLBACK_RETRY_COOKIE}=`));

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
  router.use(createDesktopAuthRouter());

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
      // The Android app refuses a server that cannot finish its sign-in.
      mobileSignIn: true,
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
    const previous = readOidcConfig();
    writeOidcConfig(next);
    // Changes to identity policy invalidate existing authorization. LAN access
    // and the explicit NO_AUTH setting still bypass the cookie gate as before.
    if (previous.enabled !== next.enabled || previous.issuer !== next.issuer
      || previous.clientId !== next.clientId || previous.clientSecret !== next.clientSecret
      || JSON.stringify(previous.allowedGroups) !== JSON.stringify(next.allowedGroups)) {
      revokeAllSessions();
    }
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
    if (!allowAuthAttempt(clientAddress(request))) return fail(response, 429, 'TOO_MANY_REQUESTS', 'Too many sign-in attempts. Wait a minute and try again.');
    const discovery = await discoverOidc(config.issuer);
    const redirectUri = redirectUriFor(request, config);
    const transaction = createTransaction(redirectUri);
    const returnTo = safeReturnTo(request.query.returnTo);
    const appChallenge = mobileChallenge(request.query.app_challenge);

    response.setHeader('set-cookie', serializeCookie(
      TRANSACTION_COOKIE,
      seal({ ...transaction, returnTo, ...(appChallenge ? { appChallenge } : {}) }),
      cookieAttributes(request.secure, 600),
    ));
    return response.redirect(302, buildAuthorizeUrl(config, discovery, transaction, redirectUri));
  }));

  router.get('/callback', asyncHandler(async (request, response) => {
    const config = readOidcConfig();
    const html = wantsHtmlNavigation(request);
    const transaction = readTransaction(request.headers.cookie);
    const appChallenge = transaction?.appChallenge;
    const returnToHint = safeReturnTo(transaction?.returnTo ?? request.query.returnTo);
    // Only a recoverable failure - the local half of the attempt expiring or
    // never completing - gets the silent one-shot retry. The marker cookie
    // (itself bounded to the same TTL as a transaction) is what stops a second
    // consecutive failure from looping forever against a genuinely broken
    // provider; it is cleared the moment a retry is actually taken.
    const retryOnceThroughProvider = (): boolean => {
      if (!html || appChallenge || hasRetryMarker(request)) return false;
      response.setHeader('set-cookie', serializeCookie(CALLBACK_RETRY_COOKIE, '1', cookieAttributes(request.secure, 600)));
      response.redirect(302, `/api/auth/oidc/start?returnTo=${encodeURIComponent(returnToHint)}`);
      return true;
    };
    const clearRetryMarker = (): void => {
      response.setHeader('set-cookie', clearedCookie(CALLBACK_RETRY_COOKIE, request.secure));
    };
    // The existing server-rendered sign-in page already reads `error`/`returnTo`
    // query params with no app bundle or API call required, so a terminal
    // failure here is reported there rather than as a bare JSON page a browser
    // navigation would otherwise render raw.
    const toLoginPage = (returnTo: string, message: string) =>
      response.redirect(302, appChallenge
        ? mobileErrorUrl(message)
        : `/login?returnTo=${encodeURIComponent(returnTo)}&error=${encodeURIComponent(message.slice(0, 200))}`);
    if (!oidcEnforcing(config)) return fail(response, 404, 'OIDC_DISABLED', 'OIDC sign-in is not configured.');
    if (!allowAuthAttempt(clientAddress(request))) return fail(response, 429, 'TOO_MANY_REQUESTS', 'Too many sign-in attempts. Wait a minute and try again.');
    if (!transaction) {
      if (retryOnceThroughProvider()) return;
      clearRetryMarker();
      const message = 'This sign-in attempt expired. Start again.';
      return html ? toLoginPage(returnToHint, message) : fail(response, 400, 'OIDC_STATE_INVALID', message);
    }
    const error = text(request.query.error, 256);
    if (error) {
      const message = text(request.query.error_description, 512) || error;
      return html ? toLoginPage(safeReturnTo(transaction.returnTo), message) : fail(response, 401, 'OIDC_PROVIDER_ERROR', message);
    }
    const state = text(request.query.state, 256);
    const code = text(request.query.code, 4096);
    if (!state || state !== transaction.state || !code) {
      if (retryOnceThroughProvider()) return;
      clearRetryMarker();
      const message = !code ? 'The provider returned no authorization code.' : 'The sign-in state did not match.';
      return html
        ? toLoginPage(safeReturnTo(transaction.returnTo), message)
        : fail(response, 400, !code ? 'OIDC_CODE_MISSING' : 'OIDC_STATE_INVALID', message);
    }
    clearRetryMarker();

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
      // reported here instead of surfacing as a bare 500 page. Not retried: a
      // provider that actually refuses the exchange will refuse it again.
      const detail = error instanceof Error ? error.message : 'The provider refused the exchange.';
      const message = `The provider rejected this sign-in: ${detail}`;
      return html ? toLoginPage(safeReturnTo(transaction.returnTo), message) : fail(response, 401, 'OIDC_SIGN_IN_FAILED', message);
    }
    const rejection = identityRejection(config, identity);
    if (rejection) {
      const message = `Sign-in is not allowed for ${identity.email}. ${rejection}`;
      return html ? toLoginPage(safeReturnTo(transaction.returnTo), message) : fail(response, 403, 'OIDC_IDENTITY_NOT_ALLOWED', message);
    }

    ensureOwner(identity);
    if (appChallenge) {
      response.setHeader('set-cookie', clearedCookie(TRANSACTION_COOKIE, request.secure));
      const { sub, email, name, idToken } = identity;
      return response.redirect(302, grantMobileSignIn(appChallenge, { sub, email, name, idToken }, safeReturnTo(transaction.returnTo)));
    }
    const session = createSession({
      sub: identity.sub,
      email: identity.email,
      name: identity.name,
      idToken: identity.idToken,
    });
    response.setHeader('set-cookie', [
      serializeCookie(SESSION_COOKIE, session.token, cookieAttributes(request.secure, session.maxAgeSeconds)),
      clearedCookie(TRANSACTION_COOKIE, request.secure),
      clearedCookie(CALLBACK_RETRY_COOKIE, request.secure),
    ]);
    // Only a same-app path is acceptable: a sealed cookie must never become an
    // open redirect into another origin.
    const destination = safeReturnTo(transaction.returnTo);
    return response.redirect(302, destination);
  }));

  router.get('/mobile/finish', asyncHandler(finishMobileSignIn));

  /**
   * End only this application's session. The identity provider's SSO session
   * belongs to other apps too and must not be ended by Gajae's sign-out.
   * Landing on /login (rather than a protected deep link) requires an explicit
   * sign-in action before the browser goes back to the provider.
   */
  router.post('/logout', asyncHandler((request, response) => {
    revokeSession(request.headers.cookie);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('set-cookie', clearedSessionCookies(request));
    return ok(response, { signedOut: true, logoutUrl: '/login' });
  }));

  router.get('/logout', asyncHandler((request, response) => {
    revokeSession(request.headers.cookie);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('set-cookie', clearedSessionCookies(request));
    return response.redirect(302, '/login');
  }));

  /**
   * Slide a live session's expiry, so an open tab does not silently lose its
   * cookie after twelve hours. The client beats this while the page is visible
   * and immediately after the machine wakes, which is exactly when a request
   * used to come back 401 and leave the UI half signed in.
   *
   * Extend only the idle expiry of an existing session, never its absolute
   * lifetime or an expired or revoked session.
   */
  router.post('/refresh', asyncHandler((request, response) => {
    const refreshed = refreshSession(request.headers.cookie);
    if (!refreshed) return fail(response, 401, 'SIGN_IN_REQUIRED', 'No sign-in session.');
    response.setHeader('set-cookie', serializeCookie(
      SESSION_COOKIE,
      refreshed.token,
      cookieAttributes(request.secure, refreshed.maxAgeSeconds),
    ));
    return ok(response, { expiresAt: refreshed.expiresAt });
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
