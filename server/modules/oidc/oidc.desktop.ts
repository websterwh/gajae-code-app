/**
 * Native installation authorization. A device initiates the flow with three
 * hashes: an exchange proof, its access bearer, and its independent renewal
 * bearer. The system browser only approves the displayed device after a real
 * Pocket ID sign-in. Neither the browser nor our persistent pending state
 * ever handles a plaintext device credential.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import express, { type Request } from 'express';

import { appConfigDb } from '@/modules/database/index.js';
import { createAuthAttemptLimiter } from '@/shared/auth-attempt-limiter.js';

import type { AutomationService } from '../automation/index.js';

import { oidcEnforcing, readOidcConfig } from './oidc.config.js';
import { clientAddress } from './oidc.middleware.js';
import { createSession, readSession, revokeDesktopSessions, SESSION_COOKIE, cookieAttributes, serializeCookie } from './oidc.sessions.js';

const PENDING_KEY = 'oidc.desktop.pending.v1';
const TICKETS_KEY = 'oidc.desktop.tickets.v1';
const PENDING_MS = 10 * 60_000;
const TICKET_MS = 30_000;
const MAX_PENDING = 128;
const allowStart = createAuthAttemptLimiter(5 * 60_000, 30);
const hexHash = (value: string) => createHash('sha256').update(value).digest('hex');
const hexProof = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const deviceIdValid = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const secretValid = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
const proofMatches = (actual: string, expected: string) => {
  const left = Buffer.from(hexHash(actual), 'hex');
  const right = Buffer.from(expected, 'hex');
  return timingSafeEqual(left, right);
};

type Approved = { issuer: string; sub: string; email: string; name?: string };
type Pending = {
  id: string; name: string; os: string;
  exchangeHash: string;
  csrf: string; expiresAt: number; policyHash: string;
  approved?: Approved;
} & ({ signInOnly: true } | {
  signInOnly?: false; deviceId: string; accessHash: string; renewalHash: string;
  legacyCredentialHash?: string;
});
type Ticket = { hash: string; policyHash: string; expiresAt: number } & (
  { deviceId: string; identity?: never } | { identity: Approved; deviceId?: never }
);

function currentPolicyHash(): string | null {
  const config = readOidcConfig();
  if (!oidcEnforcing(config)) return null;
  return hexHash(JSON.stringify([config.enabled, config.issuer, config.clientId, config.clientSecret, config.allowedGroups]));
}

function storedArray<T>(key: string): T[] {
  try {
    const value: unknown = JSON.parse(appConfigDb.get(key) ?? '[]');
    return Array.isArray(value) ? value as T[] : [];
  } catch {
    return [];
  }
}

function pending(now = Date.now()): Pending[] {
  return storedArray<Pending>(PENDING_KEY).filter(item => item && item.expiresAt > now);
}

function tickets(now = Date.now()): Ticket[] {
  return storedArray<Ticket>(TICKETS_KEY).filter(item => item && item.expiresAt > now);
}

const persistPending = (items: Pending[]) => appConfigDb.set(PENDING_KEY, JSON.stringify(items));
const persistTickets = (items: Ticket[]) => appConfigDb.set(TICKETS_KEY, JSON.stringify(items));
const nativeHeader = (request: Request) => request.get('X-Gajae-Desktop-Client') === '1'
  && request.get('Origin') === undefined && request.get('Sec-Fetch-Site') === undefined;
const deny = (code = 401) => ({ code, message: 'Desktop authorization is unavailable or expired.' });

/** Only a verified OIDC browser login can approve a new installation. */
function signedInOwner(request: Request): Approved | null {
  const session = readSession(request.headers.cookie);
  const config = readOidcConfig();
  if (!oidcEnforcing(config) || !session?.idToken || !session.sub || !session.email) return null;
  return { issuer: config.issuer, sub: session.sub, email: session.email, ...(session.name ? { name: session.name } : {}) };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/gu, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? '');
}

function sameHostBrowserPost(request: Request): boolean {
  const origin = request.get('Origin');
  const host = request.get('Host');
  if (!origin || !host || /[@\\/#\s]/u.test(host)) return false;
  try {
    const submitting = new URL(origin);
    if (!['https:', 'http:'].includes(submitting.protocol)) return false;
    const requested = new URL(`${submitting.protocol}//${host}`);
    // An HTTPS reverse proxy may terminate TLS before reaching Express.
    // Trust the canonical Host carried on the request, but never arbitrary
    // X-Forwarded-* headers sent by an untrusted client.
    return submitting.origin === origin && submitting.host === requested.host;
  } catch {
    return false;
  }
}

type NativeAutomation = Pick<AutomationService, 'remoteDevices' | 'remoteComputerHub' | 'computerUseStatus' | 'setComputerUseEnabled' | 'startBridge'>;
const defaultAutomation = async (): Promise<NativeAutomation> =>
  (await import('../automation/index.js')).automationService;

export function createDesktopAuthRouter(getAutomation: () => Promise<NativeAutomation> = defaultAutomation) {
  const router = express.Router();

  // A different endpoint prevents older servers interpreting a sign-in as enrollment.
  router.post(['/desktop/start', '/desktop/sign-in'], (request, response) => {
    response.set('Cache-Control', 'no-store');
    if (!nativeHeader(request)) return response.status(403).json(deny(403));
    if (!allowStart(clientAddress(request))) return response.status(429).json(deny(429));
    const policyHash = currentPolicyHash();
    if (!policyHash) return response.status(403).json(deny(403));
    const { deviceId, name, os, exchangeHash, accessHash, renewalHash, legacyCredentialHash } = request.body ?? {};
    const signInOnly = request.path === '/desktop/sign-in';
    if (typeof name !== 'string' || !name.trim() || name.length > 100
      || typeof os !== 'string' || !os.trim() || os.length > 100
      || !hexProof(exchangeHash) || (signInOnly
        ? deviceId !== undefined || accessHash !== undefined || renewalHash !== undefined || legacyCredentialHash !== undefined
        : !deviceIdValid(deviceId) || !hexProof(accessHash) || !hexProof(renewalHash)
          || (legacyCredentialHash !== undefined && !hexProof(legacyCredentialHash)))) {
      return response.status(400).json(deny(400));
    }
    const items = pending();
    if (items.length >= MAX_PENDING) return response.status(429).json(deny(429));
    const id = randomUUID();
    const expiresAt = Date.now() + PENDING_MS;
    items.push({
      id, name: name.trim(), os: os.trim(), exchangeHash, expiresAt, policyHash,
      ...(signInOnly ? { signInOnly: true as const } : {
        deviceId, accessHash, renewalHash,
        ...(legacyCredentialHash ? { legacyCredentialHash } : {}),
      }),
      csrf: randomBytes(32).toString('base64url'),
    });
    persistPending(items);
    // A relative URL preserves the publicly configured HTTPS origin when
    // this Express server runs behind an HTTP TLS-terminating reverse proxy.
    return response.status(201).json({
      requestId: id,
      authorizeUrl: `/api/auth/oidc/desktop/authorize?id=${id}`,
      expiresAt,
    });
  });

  router.get('/desktop/authorize', (request, response) => {
    response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    const id = request.query.id;
    const current = typeof id === 'string' ? pending().find(item => item.id === id) : undefined;
    if (!current || current.policyHash !== currentPolicyHash()) return response.status(410).send('This desktop request has expired.');
    const owner = signedInOwner(request);
    if (!owner) {
      // The Pocket ID login happens in the user's system browser, where
      // passkeys and external browser policies work without a WebView.
      const returnTo = `/api/auth/oidc/desktop/authorize?id=${encodeURIComponent(current.id)}`;
      return response.redirect(302, `/api/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`);
    }
    // Firefox submits Origin: null for form POSTs under no-referrer. Send
    // only the origin, never the URL containing the pending request ID.
    response.set('Referrer-Policy', 'strict-origin');
    response.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'");
    const action = current.signInOnly ? 'Sign in to Gajae Desktop' : 'Authorize this computer';
    const scope = current.signInOnly
      ? 'This signs in to the workspace only. It does not enable remote control.'
      : "This also enables access to this account's remote computer features.";
    return response.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Authorize Gajae Desktop</title><style>body{font:16px system-ui,sans-serif;max-width:30rem;padding:2rem;margin:6vh auto;line-height:1.6}button{background:#2563eb;color:white;padding:.85rem 1.4rem;border:0;border-radius:8px;cursor:pointer}small{color:#555}</style></head><body><h1>${action}?</h1><p>Allow <strong>${escapeHtml(current.name)}</strong> (${escapeHtml(current.os)}) to sign in as <strong>${escapeHtml(owner.email)}</strong>? ${scope}</p><p><small>Only approve a computer you just connected yourself. You can revoke it in Gajae Settings.</small></p><form method="post" action="/api/auth/oidc/desktop/authorize"><input type="hidden" name="id" value="${current.id}"><input type="hidden" name="csrf" value="${current.csrf}"><button type="submit">${action}</button></form></body></html>`);
  });

  router.post('/desktop/authorize', express.urlencoded({ extended: false }), (request, response) => {
    response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!sameHostBrowserPost(request)) return response.status(403).send('Authorization origin rejected.');
    const owner = signedInOwner(request);
    const id = request.body?.id;
    const items = pending();
    const current = typeof id === 'string' ? items.find(item => item.id === id) : undefined;
    if (!owner || !current || current.policyHash !== currentPolicyHash()
      || current.approved || request.body?.csrf !== current.csrf) return response.status(403).send('Desktop request unavailable.');
    current.approved = owner;
    persistPending(items);
    if (current.signInOnly) return response.type('html').send('<!doctype html><meta charset="utf-8"><title>Gajae sign-in</title><p>Return to Gajae Desktop to finish signing in.</p>');
    return response.type('html').send('<!doctype html><meta charset="utf-8"><title>Gajae Desktop authorized</title><p>This computer has been authorized. Return to Gajae Desktop to finish connecting.</p>');
  });

  router.post('/desktop/exchange', async (request, response) => {
    response.set('Cache-Control', 'no-store');
    if (!nativeHeader(request)) return response.status(403).json(deny(403));
    const { requestId, verifier } = request.body ?? {};
    const items = pending();
    const current = typeof requestId === 'string' ? items.find(item => item.id === requestId) : undefined;
    if (!secretValid(verifier) || !current || !proofMatches(verifier, current.exchangeHash)
      || current.policyHash !== currentPolicyHash()) return response.status(401).json(deny());
    if (!current.approved) return response.status(202).json({ pending: true });
    // Consume synchronously before getAutomation() first yields. Two
    // simultaneous HTTP exchanges must not both observe the same approved
    // request as redeemable, even while a lazy service is initializing.
    persistPending(items.filter(item => item.id !== current.id));
    if (current.signInOnly) {
      const ticket = randomBytes(32).toString('base64url');
      const available = tickets();
      available.push({ hash: hexHash(ticket), identity: current.approved,
        policyHash: current.policyHash, expiresAt: Date.now() + TICKET_MS });
      persistTickets(available.slice(-MAX_PENDING));
      return response.status(201).json({ bootstrapUrl: `/api/auth/oidc/desktop/bootstrap?ticket=${ticket}` });
    }
    const service = await getAutomation();
    const result = service.remoteDevices.enrollNativeHashed(
      { issuer: current.approved.issuer, sub: current.approved.sub },
      {
        id: current.deviceId, name: current.name, os: current.os,
        credentialHash: current.accessHash, renewalHash: current.renewalHash,
        ...(current.legacyCredentialHash ? { legacyCredentialHash: current.legacyCredentialHash } : {}),
        policyHash: current.policyHash,
        identity: { sub: current.approved.sub, email: current.approved.email, ...(current.approved.name ? { name: current.approved.name } : {}) },
      },
    );
    // The browser enrollment request is single-use. The registry permits an
    // existing OIDC ID only for the same owner, or upgrades a legacy record in
    // place when the native client proves possession of its old bearer hash.
    // Disabled, revoked and differently owned registrations remain rejected.
    if (!result) return response.status(403).json(deny(403));
    if (!service.remoteDevices.selectedDeviceId()) service.remoteDevices.select(current.deviceId);
    if (!service.computerUseStatus().enabled) service.setComputerUseEnabled(true);
    void service.startBridge().catch(() => undefined);
    service.remoteComputerHub.notifyDevicesChanged();
    return response.status(201).json({
      device: result.device,
      accessExpiresAt: result.device.accessExpiresAt,
      renewalExpiresAt: result.renewalExpiresAt,
    });
  });

  router.post('/desktop/renew', async (request, response) => {
    response.set('Cache-Control', 'no-store');
    const { deviceId, accessHash, renewalHash } = request.body ?? {};
    const secret = request.get('X-Gajae-Desktop-Renewal');
    const policyHash = currentPolicyHash();
    if (!nativeHeader(request) || !deviceIdValid(deviceId) || !hexProof(accessHash) || !hexProof(renewalHash)
      || !secretValid(secret) || !policyHash) return response.status(401).json(deny());
    const service = await getAutomation();
    const updated = service.remoteDevices.renewNative(deviceId, secret, {
      credential: accessHash, renewalCredential: renewalHash, policyHash,
    });
    if (!updated) return response.status(401).json(deny());
    service.remoteComputerHub.disconnect(deviceId, 'revoked');
    service.remoteComputerHub.notifyDevicesChanged();
    return response.json(updated);
  });

  router.post('/desktop/session', async (request, response) => {
    response.set('Cache-Control', 'no-store');
    const { deviceId } = request.body ?? {};
    const renewal = request.get('X-Gajae-Desktop-Renewal');
    const policyHash = currentPolicyHash();
    if (!nativeHeader(request) || !deviceIdValid(deviceId) || !secretValid(renewal) || !policyHash) {
      return response.status(401).json(deny());
    }
    const service = await getAutomation();
    if (!service.remoteDevices.verifyNativeRenewal(deviceId, renewal, policyHash)
      || !service.remoteDevices.nativeSessionIdentity(deviceId)) return response.status(401).json(deny());
    const ticket = randomBytes(32).toString('base64url');
    const items = tickets();
    items.push({ hash: hexHash(ticket), deviceId, policyHash, expiresAt: Date.now() + TICKET_MS });
    persistTickets(items.slice(-MAX_PENDING));
    return response.json({ bootstrapUrl: `/api/auth/oidc/desktop/bootstrap?ticket=${ticket}` });
  });

  router.get('/desktop/bootstrap', async (request, response) => {
    response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const token = request.query.ticket;
    const items = tickets();
    const current = typeof token === 'string' && secretValid(token)
      ? items.find(item => proofMatches(token, item.hash)) : undefined;
    // Ticket lookup is single-use even when a later policy check refuses it.
    if (!current) return response.status(401).send('Desktop sign-in ticket expired.');
    persistTickets(items.filter(item => item !== current));
    if (current.policyHash !== currentPolicyHash()) return response.status(401).send('Desktop sign-in is no longer authorized.');
    if (current.identity) {
      const { sub, email, name } = current.identity;
      const session = createSession({ sub, email, ...(name ? { name } : {}) });
      response.set('Set-Cookie', serializeCookie(SESSION_COOKIE, session.token, cookieAttributes(request.secure, session.maxAgeSeconds)));
      return response.redirect(303, '/');
    }
    const service = await getAutomation();
    const identity = service.remoteDevices.nativeSessionIdentity(current.deviceId, current.policyHash);
    if (!identity || !service.remoteDevices.needsOidcOwner(current.deviceId)
      || current.policyHash !== currentPolicyHash()) return response.status(401).send('Desktop sign-in is no longer authorized.');
    const session = createSession({ ...identity, desktopDeviceId: current.deviceId });
    response.set('Set-Cookie', serializeCookie(SESSION_COOKIE, session.token, cookieAttributes(request.secure, session.maxAgeSeconds)));
    return response.redirect(303, '/');
  });

  router.post('/desktop/revoke', async (request, response) => {
    response.set('Cache-Control', 'no-store');
    const { deviceId } = request.body ?? {};
    const renewal = request.get('X-Gajae-Desktop-Renewal');
    if (!nativeHeader(request) || !deviceIdValid(deviceId) || !secretValid(renewal)) {
      return response.status(401).json(deny());
    }
    const service = await getAutomation();
    // A user can always turn off their own installed device, even after an
    // admin disables OIDC or changes its policies. Renewal remains stricter.
    if (!service.remoteDevices.verifyNativeRenewal(deviceId, renewal, undefined, true)) {
      // The prior 204 may have been lost during a network disconnect.
      // A hash of the revoked proof permits idempotent confirmation only.
      if (service.remoteDevices.verifyRevokedNativeRenewal(deviceId, renewal)) {
        return response.status(204).end();
      }
      return response.status(401).json(deny());
    }
    service.remoteDevices.revoke(deviceId);
    revokeDesktopSessions(deviceId);
    service.remoteComputerHub.disconnect(deviceId, 'revoked');
    service.remoteComputerHub.notifyDevicesChanged();
    return response.status(204).end();
  });

  return router;
}
