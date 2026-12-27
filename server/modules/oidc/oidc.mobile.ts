/**
 * Sign-in for the Android app. The ordinary provider flow runs in a browser tab
 * the app opens over itself, and the callback hands a one-use code back through
 * the app's own URL scheme.
 *
 * No approval page is needed: the code is delivered only to the phone that is
 * signing in, and redeeming it takes the secret whose hash started the flow, so
 * neither a forwarded sign-in link nor another app claiming the scheme can use it.
 */
import { createHash, randomBytes } from 'node:crypto';

import type { Request, Response } from 'express';

import { cookieAttributes, createSession, serializeCookie, SESSION_COOKIE, type OidcSession } from './oidc.sessions.js';

const APP_RETURN = 'com.gajae.mobile://signed-in';
const CODE_MS = 60_000;

type Grant = { challenge: string; identity: Omit<OidcSession, 'exp'>; returnTo: string; expiresAt: number };
const grants = new Map<string, Grant>();

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export const mobileChallenge = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value) ? value : undefined;

export function mobileErrorUrl(message: string): string {
  return `${APP_RETURN}?error=${encodeURIComponent(message.slice(0, 200))}`;
}

export function grantMobileSignIn(challenge: string, identity: Grant['identity'], returnTo: string, now = Date.now()): string {
  for (const [key, grant] of grants) if (grant.expiresAt <= now) grants.delete(key);
  const code = randomBytes(32).toString('base64url');
  grants.set(digest(code), { challenge, identity, returnTo, expiresAt: now + CODE_MS });
  return `${APP_RETURN}?code=${code}`;
}

/** Opened by the app's WebView, which is where the session cookie has to land. */
export function finishMobileSignIn(request: Request, response: Response): void {
  response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const { code, verifier } = request.query;
  const key = typeof code === 'string' ? digest(code) : '';
  const grant = grants.get(key);
  grants.delete(key);
  // Another website must not be able to sign this browser in to an account.
  if (!grant || grant.expiresAt <= Date.now() || typeof verifier !== 'string'
    || digest(verifier) !== grant.challenge || request.get('Sec-Fetch-Site') === 'cross-site') {
    response.redirect(302, `/login?error=${encodeURIComponent('This sign-in attempt expired. Start again.')}`);
    return;
  }
  const session = createSession({ ...grant.identity, persistent: true });
  response.setHeader('set-cookie', serializeCookie(
    SESSION_COOKIE, session.token, cookieAttributes(request.secure, session.maxAgeSeconds),
  ));
  response.redirect(303, grant.returnTo);
}
