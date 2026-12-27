import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { appConfigDb, getConnection } from '@/modules/database/index.js';

const SECRET_KEY = 'oidc.session.secret.v1';

export const SESSION_COOKIE = 'gajae_oidc_session';
export const TRANSACTION_COOKIE = 'gajae_oidc_tx';
/**
 * Idle session lifetime. Refreshes are also bounded by the absolute expiry
 * recorded at login (GAJAE_SESSION_MAX_HOURS, default seven days).
 */
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
/** A phone app is opened days apart, so its idle window is thirty days. */
export const PERSISTENT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const PERSISTENT_SESSION_MAX_HOURS = 365 * 24;

export type OidcSession = {
  sub: string;
  email: string;
  name?: string;
  /**
   * The id_token this session was created from, kept only as the
   * `id_token_hint` for RP-initiated logout; retained only on the server.
   */
  idToken?: string;
  /** Issued only after a native installation's independent renewal proof. */
  desktopDeviceId?: string;
  /** Signed in from the mobile app; uses the longer idle and absolute windows. */
  persistent?: boolean;
  /** Epoch milliseconds. */
  exp: number;
};

export type OidcTransaction = {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  /** Where the browser lands after a successful sign-in. */
  returnTo: string;
  /** Present when the Android app started this sign-in: the hash of its secret. */
  appChallenge?: string;
  exp: number;
};

function signingSecret(): string {
  const stored = appConfigDb.get(SECRET_KEY);
  if (stored) return stored;
  const minted = randomBytes(32).toString('base64url');
  appConfigDb.set(SECRET_KEY, minted);
  return minted;
}

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

function sign(payload: string): string {
  return createHmac('sha256', signingSecret()).update(payload).digest('base64url');
}

function compare(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function seal<T extends object>(value: T): string {
  const payload = encode(value);
  return `${payload}.${sign(payload)}`;
}

export function open<T extends object>(token: string | undefined | null): T | null {
  if (!token) return null;
  const separator = token.lastIndexOf('.');
  if (separator <= 0) return null;
  const payload = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  if (!compare(signature, sign(payload))) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as T & { exp?: number };
    if (typeof value.exp !== 'number' || value.exp <= Date.now()) return null;
    return value as T;
  } catch {
    return null;
  }
}

type SessionIdentity = Omit<OidcSession, 'exp'>;
type SessionRow = { identity_json: string; expires_at: number; max_expires_at: number };

/** An explicit GAJAE_SESSION_MAX_HOURS caps every session, persistent or not. */
function maxSessionMs(persistent = false, env: NodeJS.ProcessEnv = process.env): number {
  const fallback = persistent ? PERSISTENT_SESSION_MAX_HOURS : 168;
  const hours = Number(env.GAJAE_SESSION_MAX_HOURS || fallback);
  return (Number.isFinite(hours) && hours >= 1 && hours <= 8760 ? hours : 168) * 60 * 60 * 1000;
}

const idleSessionMs = (persistent = false): number =>
  (persistent ? PERSISTENT_SESSION_TTL_SECONDS : SESSION_TTL_SECONDS) * 1000;

/**
 * The mobile app marks its WebView's user agent. The marker is not a
 * credential: it only selects the lifetime of a session the caller has already
 * authenticated for.
 */
export function wantsPersistentSession(userAgent: string | undefined): boolean {
  return /(?:^|\s)GajaeMobile\/\d/u.test(userAgent ?? '');
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

function sessionKey(cookieHeader: string | undefined): string | null {
  const token = cookieValue(cookieHeader, SESSION_COOKIE);
  return token && /^[A-Za-z0-9_-]{43}$/u.test(token) ? hashToken(token) : null;
}

function liveSession(key: string, now: number): SessionRow | undefined {
  return getConnection().prepare(
    'SELECT identity_json, expires_at, max_expires_at FROM auth_sessions WHERE token_hash = ? AND expires_at > ? AND max_expires_at > ?',
  ).get(key, now, now) as SessionRow | undefined;
}

function cookieLifetime(expiresAt: number, now: number): number {
  return Math.max(1, Math.floor((expiresAt - now) / 1000));
}

/** A new login creates an opaque, revocable credential; only its hash is stored. */
export function createSession(identity: SessionIdentity, now = Date.now()) {
  const token = randomBytes(32).toString('base64url');
  const maxExpiresAt = now + maxSessionMs(identity.persistent);
  const expiresAt = Math.min(now + idleSessionMs(identity.persistent), maxExpiresAt);
  const db = getConnection();
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ? OR max_expires_at <= ?').run(now, now);
  db.prepare('INSERT INTO auth_sessions (token_hash, identity_json, expires_at, max_expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), JSON.stringify(identity), expiresAt, maxExpiresAt);
  return { token, expiresAt, maxAgeSeconds: cookieLifetime(expiresAt, now) };
}

export function readSession(cookieHeader: string | undefined, now = Date.now()): OidcSession | null {
  const key = sessionKey(cookieHeader);
  if (!key) return null;
  try {
    const row = liveSession(key, now);
    if (!row) return null;
    return { ...(JSON.parse(row.identity_json) as SessionIdentity), exp: row.expires_at };
  } catch {
    // Missing/unreadable session state is never permission to admit a caller.
    return null;
  }
}

export function refreshSession(cookieHeader: string | undefined, now = Date.now()) {
  const key = sessionKey(cookieHeader);
  if (!key) return null;
  const row = liveSession(key, now);
  if (!row) return null;
  const { persistent } = JSON.parse(row.identity_json) as SessionIdentity;
  const expiresAt = Math.min(now + idleSessionMs(persistent), row.max_expires_at);
  getConnection().prepare('UPDATE auth_sessions SET expires_at = ? WHERE token_hash = ?').run(expiresAt, key);
  return { token: cookieValue(cookieHeader, SESSION_COOKIE)!, expiresAt, maxAgeSeconds: cookieLifetime(expiresAt, now) };
}

export function revokeSession(cookieHeader: string | undefined): void {
  const key = sessionKey(cookieHeader);
  if (key) getConnection().prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(key);
}

export function revokeAllSessions(): void {
  getConnection().prepare('DELETE FROM auth_sessions').run();
}

/** Installation revocation must also end workspace sessions that installation
 * minted. Ordinary Pocket ID browser sessions and other installations are
 * unaffected. This is a rare owner action, so scanning the small session table
 * avoids adding another identity index to the existing database schema. */
export function revokeDesktopSessions(deviceId: string): void {
  const db = getConnection();
  const rows = db.prepare('SELECT token_hash, identity_json FROM auth_sessions').all() as Array<{
    token_hash: string; identity_json: string;
  }>;
  const deletion = db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?');
  for (const row of rows) {
    try {
      const identity = JSON.parse(row.identity_json) as { desktopDeviceId?: unknown };
      if (identity.desktopDeviceId === deviceId) deletion.run(row.token_hash);
    } catch {
      // An unreadable session is never used as authorization by readSession.
    }
  }
}

/** Whether the request carries a valid sign-in cookie, without exposing the claims. */
export function hasSessionCookie(cookieHeader: string | undefined): boolean {
  return readSession(cookieHeader) !== null;
}

export function readTransaction(cookieHeader: string | undefined): OidcTransaction | null {
  return open<OidcTransaction>(cookieValue(cookieHeader, TRANSACTION_COOKIE));
}

function cookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      // A malformed client cookie is not a credential; never throw from the
      // synchronous WebSocket admission callback or HTTP authentication gate.
      return null;
    }
  }
  return null;
}

/** `Secure` only when the request arrived over TLS, so plain-http self-hosting works. */
export function cookieAttributes(secure: boolean, maxAgeSeconds: number): string {
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function serializeCookie(name: string, value: string, attributes: string): string {
  return `${name}=${encodeURIComponent(value)}; ${attributes}`;
}

export function clearedCookie(name: string, secure: boolean): string {
  return `${name}=; ${cookieAttributes(secure, 0)}`;
}
