import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import { appConfigDb } from '@/modules/database/index.js';

/**
 * The optional local password the sign-in page's form checks.
 *
 * It is stored as a scrypt hash rather than the password, and only this module
 * reads or writes it. A deployment can instead leave it unset and sign in with
 * `GAJAE_LOCAL_PASSWORD`, the deployment `API_KEY` or a per-user `ck_` key;
 * this exists so a password can be set from Settings, without a redeploy, when
 * the provider is unavailable.
 */
const CREDENTIALS_KEY = 'local.credentials.v1';
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 512;

export type StoredCredentials = { username: string; salt: string; hash: string };

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

function normalizeUsername(value: unknown): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.slice(0, 128) || 'owner';
}

export function readLocalCredentials(): StoredCredentials | null {
  const raw = appConfigDb.get(CREDENTIALS_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCredentials>;
    if (typeof parsed.salt !== 'string' || typeof parsed.hash !== 'string') return null;
    return { username: normalizeUsername(parsed.username), salt: parsed.salt, hash: parsed.hash };
  } catch {
    return null;
  }
}

export function localUsername(env: NodeJS.ProcessEnv = process.env): string {
  return readLocalCredentials()?.username
    ?? (String(env.GAJAE_LOCAL_USERNAME ?? '').trim() || 'owner');
}

export async function verifyLocalPassword(password: string): Promise<string | null> {
  const stored = readLocalCredentials();
  if (!stored || !password) return null;
  const derived = await scrypt(password, Buffer.from(stored.salt, 'hex'), 64);
  const expected = Buffer.from(stored.hash, 'hex');
  if (derived.length !== expected.length || !timingSafeEqual(derived, expected)) return null;
  return stored.username;
}

export function validateLocalPassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `A password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return 'That password is too long.';
  return null;
}

export async function setLocalPassword(password: string, username?: string): Promise<void> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  const value: StoredCredentials = {
    username: normalizeUsername(username),
    salt: salt.toString('hex'),
    hash: derived.toString('hex'),
  };
  appConfigDb.set(CREDENTIALS_KEY, JSON.stringify(value));
}

export function clearLocalPassword(): void {
  appConfigDb.delete(CREDENTIALS_KEY);
}

export function hasStoredLocalPassword(): boolean {
  return readLocalCredentials() !== null;
}
