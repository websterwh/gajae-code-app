import express, { type Request, type Response } from 'express';

import { apiKeysDb } from '@/modules/database/index.js';
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  clientAddress,
  cookieAttributes,
  localAccessAdmits,
  noAuthEnabled,
  oidcEnforcing,
  readOidcConfig,
  readSession,
  seal,
  serializeCookie,
} from '@/modules/oidc/index.js';
import { secureEqual } from '@/middleware/desktop-auth.js';
import { asyncHandler } from '@/shared/utils.js';

import {
  clearLocalPassword,
  hasStoredLocalPassword,
  localUsername,
  readLocalCredentials,
  setLocalPassword,
  validateLocalPassword,
  verifyLocalPassword,
} from './local-credentials.js';

/**
 * The username-and-password form on the sign-in page.
 *
 * The owner account this app creates for the provider has no local password,
 * so the credentials accepted here are the ones a deployment actually has: a
 * password stored from Settings, `GAJAE_LOCAL_PASSWORD`, the deployment
 * `API_KEY`, or a revocable per-user `ck_` key. A session minted this way is the
 * same sealed cookie every other route already understands.
 */

const LOCAL_PASSWORD_ENV = 'GAJAE_LOCAL_PASSWORD';

const LOCAL_WINDOW_MS = 5 * 60 * 1000;
const LOCAL_MAX_PER_WINDOW = 20;
const attempts = new Map<string, { count: number; resetAt: number }>();

function allowAttempt(request: Request): boolean {
  const now = Date.now();
  const key = clientAddress(request) || 'unknown';
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    if (attempts.size > 5_000) {
      for (const [candidate, value] of attempts) {
        if (value.resetAt <= now) attempts.delete(candidate);
      }
    }
    attempts.set(key, { count: 1, resetAt: now + LOCAL_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= LOCAL_MAX_PER_WINDOW;
}

function envPassword(): string {
  return String(process.env[LOCAL_PASSWORD_ENV] ?? '').trim();
}

function deploymentKey(): string {
  return String(process.env.API_KEY ?? '').trim();
}

/** Whether the sign-in page should render the password form at all. */
export function localLoginEnabled(): boolean {
  return hasStoredLocalPassword() || Boolean(envPassword()) || Boolean(deploymentKey());
}

/** The username the form starts with, so a set password is not a guessing game. */
export function localLoginUsername(): string {
  return localUsername();
}

async function identityFor(username: string, password: string): Promise<string | null> {
  if (!password) return null;
  const stored = await verifyLocalPassword(password);
  if (stored) {
    return username.toLowerCase() === stored.toLowerCase() ? stored : null;
  }
  const configured = envPassword();
  if (configured && secureEqual(password, configured)) {
    return username.toLowerCase() === localUsername().toLowerCase() ? localUsername() : null;
  }
  const key = deploymentKey();
  if (key && secureEqual(password, key)) return username || 'owner';
  try {
    const owner = apiKeysDb.validateApiKey(password) as { username?: string } | undefined;
    if (owner) return username || owner.username || 'owner';
  } catch {
    // The database may be unreadable during startup; the env credentials above
    // are the only ones in that case.
  }
  return null;
}

const fail = (response: Response, status: number, code: string, message: string) => response
  .status(status)
  .json({ success: false, error: { code, message } });

/**
 * Setting or clearing the stored password is an owner action: a session, a
 * client the local-access toggle admits, or a deployment where sign-in is
 * simply not in force. It mirrors the authentication settings guard.
 */
function requireOwner(request: Request, response: Response): boolean {
  const config = readOidcConfig();
  if (!oidcEnforcing(config) || noAuthEnabled()) return true;
  if (readSession(request.headers.cookie)) return true;
  if (localAccessAdmits(request, config)) return true;
  fail(response, 401, 'SIGN_IN_REQUIRED', 'Sign in to change the local password.');
  return false;
}

export function createLocalAuthRouter() {
  const router = express.Router();

  router.get('/status', asyncHandler((request, response) => {
    if (!requireOwner(request, response)) return;
    const stored = readLocalCredentials();
    return response.json({
      success: true,
      data: {
        hasPassword: Boolean(stored),
        username: localUsername(),
        envPassword: Boolean(envPassword()),
      },
    });
  }));

  router.put('/password', asyncHandler(async (request, response) => {
    if (!requireOwner(request, response)) return;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const problem = validateLocalPassword(body.password);
    if (problem) return fail(response, 400, 'LOCAL_PASSWORD_INVALID', problem);
    await setLocalPassword(body.password as string, typeof body.username === 'string' ? body.username : undefined);
    return response.json({ success: true, data: { hasPassword: true, username: localUsername() } });
  }));

  router.delete('/password', asyncHandler((request, response) => {
    if (!requireOwner(request, response)) return;
    clearLocalPassword();
    return response.json({ success: true, data: { hasPassword: false, username: localUsername() } });
  }));

  router.post('/login', asyncHandler(async (request, response) => {
    const config = readOidcConfig();
    if (!oidcEnforcing(config)) return fail(response, 404, 'LOCAL_LOGIN_DISABLED', 'Sign-in is not configured.');
    if (!localLoginEnabled()) {
      return fail(response, 404, 'LOCAL_LOGIN_DISABLED', 'No local password is configured. Use single sign-on.');
    }
    if (!allowAttempt(request)) {
      return fail(response, 429, 'TOO_MANY_REQUESTS', 'Too many sign-in attempts. Wait a minute and try again.');
    }

    const body = (request.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim().slice(0, 128) : '';
    const password = typeof body.password === 'string' ? body.password.slice(0, 512) : '';
    const identity = await identityFor(username, password);
    if (!identity) return fail(response, 401, 'INVALID_CREDENTIALS', 'That username or password is not accepted.');

    const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
    const session = seal({
      sub: `local:${identity}`,
      email: identity,
      name: identity,
      exp: expiresAt,
    });
    response.setHeader('set-cookie', serializeCookie(
      SESSION_COOKIE,
      session,
      cookieAttributes(request.secure, SESSION_TTL_SECONDS),
    ));
    return response.json({ success: true, data: { signedIn: true, expiresAt } });
  }));

  return router;
}
