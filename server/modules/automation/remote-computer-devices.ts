import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import { appConfigDb } from '@/modules/database/index.js';

import type { RemoteCuaReadiness } from '../../../shared/remote-cua-protocol.js';

const CONFIG_KEY = 'automation.remoteComputerDevices.v1';
const PAIRING_TTL_MS = 10 * 60_000;

export type RemoteComputerDevice = {
  id: string;
  name: string;
  os: string;
  enabled: boolean;
  revoked: boolean;
  credentialHash: string;
  publicIdentity: string;
  pairedAt: number;
  lastSeenAt?: number;
  readiness?: RemoteCuaReadiness;
  /** Short-lived native access grant; legacy paired clients have no expiry. */
  accessExpiresAt?: number;
};

type Pairing = { hash: string; expiresAt: number; used: boolean };
type StoredDevice = RemoteComputerDevice & {
  enrollmentOwner?: string;
  renewalHash?: string;
  renewalExpiresAt?: number;
  oidcPolicyHash?: string;
  desktopIdentity?: { sub: string; email: string; name?: string };
};
type Stored = {
  devices: StoredDevice[];
  pairings: Pairing[];
  selectedDeviceId?: string;
  revokedEnrollmentIds?: string[];
  /** Hashed renewal proofs for idempotent native offline revoke retries. */
  revokedRenewalHashes?: Record<string, string>;
};
type Storage = Pick<typeof appConfigDb, 'get' | 'set'>;

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
function read(storage: Storage): Stored {
  try {
    const value = storage.get(CONFIG_KEY);
    if (!value) return { devices: [], pairings: [] };
    const parsed = JSON.parse(value) as Stored;
    return Array.isArray(parsed.devices) && Array.isArray(parsed.pairings) ? parsed : { devices: [], pairings: [] };
  } catch { return { devices: [], pairings: [] }; }
}
function publicDevice(device: StoredDevice): Omit<RemoteComputerDevice, 'credentialHash'> {
  const {
    credentialHash: _credentialHash, enrollmentOwner: _enrollmentOwner,
    renewalHash: _renewalHash, renewalExpiresAt: _renewalExpiresAt,
    oidcPolicyHash: _oidcPolicyHash, desktopIdentity: _desktopIdentity, ...result
  } = device;
  return result;
}

/**
 * The one definition of "this credential is live": the stored record matches
 * and the device has been trusted. Both the hub handshake and the HTTP
 * automation gate call this, so they cannot disagree about a credential.
 */
function matchesCredential(device: RemoteComputerDevice, credential: string): boolean {
  if (!credential) return false;
  const stored = Buffer.from(device.credentialHash);
  const candidate = Buffer.from(hash(credential));
  return stored.length === candidate.length && timingSafeEqual(stored, candidate);
}

function matchesDigest(storedDigest: string, candidateDigest: string): boolean {
  if (!/^[a-f0-9]{64}$/iu.test(storedDigest) || !/^[a-f0-9]{64}$/iu.test(candidateDigest)) return false;
  const stored = Buffer.from(storedDigest, 'hex');
  const candidate = Buffer.from(candidateDigest, 'hex');
  return stored.length === candidate.length && timingSafeEqual(stored, candidate);
}

function accessLive(device: RemoteComputerDevice, now: number): boolean {
  return device.accessExpiresAt === undefined || device.accessExpiresAt > now;
}

export const NATIVE_ACCESS_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const NATIVE_RENEWAL_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

/** Durable pairing and device state. Plain credentials are never persisted. */
export class RemoteComputerDeviceRegistry {
  constructor(private readonly storage: Storage = appConfigDb, private readonly now = () => Date.now()) {}
  private save(value: Stored): void { this.storage.set(CONFIG_KEY, JSON.stringify(value)); }

  list() { return read(this.storage).devices.map(publicDevice); }
  selectedDeviceId(): string | undefined { return read(this.storage).selectedDeviceId; }
  /** A Pocket ID enrolled desktop can only be controlled by the exact
   * issuer + subject that enrolled it; legacy paired devices retain their
   * previous single-owner server semantics. Neither owner key nor credential
   * is part of the public device-list DTO. */
  needsOidcOwner(id: string): boolean {
    return read(this.storage).devices.some(device => device.id === id && Boolean(device.enrollmentOwner));
  }
  isOidcOwner(id: string, owner: { issuer: string; sub: string }): boolean {
    const device = read(this.storage).devices.find(candidate => candidate.id === id);
    return Boolean(device?.enrollmentOwner && device.enrollmentOwner === hash(JSON.stringify([owner.issuer, owner.sub])));
  }

  select(id: string | undefined): void {
    const state = read(this.storage);
    if (id && !state.devices.some(device => device.id === id && device.enabled && !device.revoked)) {
      throw new Error('Remote computer device is not enabled.');
    }
    state.selectedDeviceId = id;
    this.save(state);
  }
  issuePairing(): { token: string; expiresAt: number } {
    const state = read(this.storage);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + PAIRING_TTL_MS;
    state.pairings = state.pairings.filter(pairing => pairing.expiresAt > this.now() && !pairing.used);
    state.pairings.push({ hash: hash(token), expiresAt, used: false });
    this.save(state);
    return { token, expiresAt };
  }
  /** Called only after a native request has established the OIDC identity. */
  enroll(owner: { issuer: string; sub: string }, input: {
    id: string; name: string; os: string; credential: string;
    renewalCredential?: string; policyHash?: string;
    identity?: { sub: string; email: string; name?: string };
  }) {
    const state = read(this.storage);
    const ownerKey = hash(JSON.stringify([owner.issuer, owner.sub]));
    if (state.revokedEnrollmentIds?.includes(input.id)) return null;
    const existing = state.devices.find(device => device.id === input.id);
    if (existing) {
      if (existing.enrollmentOwner !== ownerKey || !existing.enabled || existing.revoked
        || !matchesCredential(existing, input.credential)) return null;
      return { device: publicDevice(existing), created: false };
    }
    const device: StoredDevice = {
      id: input.id,
      name: input.name.trim().slice(0, 100) || 'Remote computer',
      os: input.os.trim().slice(0, 100) || 'unknown',
      enabled: true,
      revoked: false,
      credentialHash: hash(input.credential),
      ...(input.renewalCredential && input.policyHash ? {
        renewalHash: hash(input.renewalCredential),
        renewalExpiresAt: this.now() + NATIVE_RENEWAL_LIFETIME_MS,
        oidcPolicyHash: input.policyHash,
        accessExpiresAt: this.now() + NATIVE_ACCESS_LIFETIME_MS,
        ...(input.identity ? { desktopIdentity: input.identity } : {}),
      } : {}),
      publicIdentity: randomBytes(32).toString('base64url'),
      pairedAt: this.now(),
      enrollmentOwner: ownerKey,
    };
    state.devices.push(device);
    this.save(state);
    return { device: publicDevice(device), created: true };
  }
  /** The system-browser approval exchange never needs to persist plaintext
   * bearer credentials, including in its short-lived pending request. */
  enrollNativeHashed(owner: { issuer: string; sub: string }, input: {
    id: string; name: string; os: string; credentialHash: string;
    renewalHash: string; policyHash: string;
    /** Hash of the existing legacy companion bearer, used only to migrate
     * that exact enabled registration after explicit Pocket ID approval. */
    legacyCredentialHash?: string;
    identity: { sub: string; email: string; name?: string };
  }): { device: Omit<RemoteComputerDevice, 'credentialHash'>; renewalExpiresAt: number } | null {
    const state = read(this.storage);
    if (state.revokedEnrollmentIds?.includes(input.id)) return null;
    const ownerKey = hash(JSON.stringify([owner.issuer, owner.sub]));
    const existing = state.devices.find(device => device.id === input.id);
    if (existing) {
      // An explicitly approved Pocket ID re-enrollment may rotate an expired
      // offline installation's native proofs, but it must preserve the same
      // device identity and owner. A legacy companion can be upgraded in place
      // only when the native client proves possession of its old random bearer
      // by presenting that bearer’s SHA-256 digest. Never adopt a legacy,
      // disabled, revoked or differently owned registration from its ID alone.
      if (!existing.enabled || existing.revoked) return null;
      if (existing.enrollmentOwner) {
        if (existing.enrollmentOwner !== ownerKey) return null;
      } else {
        if (!input.legacyCredentialHash
          || !matchesDigest(existing.credentialHash, input.legacyCredentialHash)) return null;
        existing.enrollmentOwner = ownerKey;
      }
      existing.name = input.name.trim().slice(0, 100) || existing.name;
      existing.os = input.os.trim().slice(0, 100) || existing.os;
      existing.credentialHash = input.credentialHash;
      existing.renewalHash = input.renewalHash;
      existing.oidcPolicyHash = input.policyHash;
      existing.desktopIdentity = input.identity;
      existing.accessExpiresAt = this.now() + NATIVE_ACCESS_LIFETIME_MS;
      existing.renewalExpiresAt = this.now() + NATIVE_RENEWAL_LIFETIME_MS;
      this.save(state);
      return { device: publicDevice(existing), renewalExpiresAt: existing.renewalExpiresAt };
    }
    const device: StoredDevice = {
      id: input.id,
      name: input.name.trim().slice(0, 100) || 'Remote computer',
      os: input.os.trim().slice(0, 100) || 'unknown',
      enabled: true, revoked: false,
      credentialHash: input.credentialHash,
      renewalHash: input.renewalHash,
      oidcPolicyHash: input.policyHash,
      desktopIdentity: input.identity,
      enrollmentOwner: ownerKey,
      accessExpiresAt: this.now() + NATIVE_ACCESS_LIFETIME_MS,
      renewalExpiresAt: this.now() + NATIVE_RENEWAL_LIFETIME_MS,
      publicIdentity: randomBytes(32).toString('base64url'),
      pairedAt: this.now(),
    };
    state.devices.push(device);
    this.save(state);
    return { device: publicDevice(device), renewalExpiresAt: device.renewalExpiresAt! };
  }

  /** A distinct per-installation renewal secret can rotate an expiring access
   * credential after its predecessor expires. A server-side removal/revocation
   * makes renewal impossible, even when the client still has its secret. */
  renewNative(id: string, currentRenewal: string, next: {
    credential: string; renewalCredential: string; policyHash: string;
  }): { accessExpiresAt: number; renewalExpiresAt: number } | null {
    const state = read(this.storage);
    const device = state.devices.find(candidate => candidate.id === id);
    if (!device || !device.enrollmentOwner || !device.enabled || device.revoked
      || !device.renewalHash || !device.renewalExpiresAt
      || device.renewalExpiresAt <= this.now() || device.oidcPolicyHash !== next.policyHash
      || !matchesCredential({ ...device, credentialHash: device.renewalHash }, currentRenewal)) return null;
    // The native request sends only hashes of freshly generated secrets.
    device.credentialHash = next.credential;
    device.renewalHash = next.renewalCredential;
    device.accessExpiresAt = this.now() + NATIVE_ACCESS_LIFETIME_MS;
    device.renewalExpiresAt = this.now() + NATIVE_RENEWAL_LIFETIME_MS;
    this.save(state);
    return { accessExpiresAt: device.accessExpiresAt, renewalExpiresAt: device.renewalExpiresAt };
  }

  /** Native session bootstrap checks the renewal credential without rotating
   * it. A browser cannot access this proof stored outside its cookie jar. */
  verifyNativeRenewal(id: string, renewal: string, policyHash?: string, allowDisabled = false): boolean {
    const device = read(this.storage).devices.find(candidate => candidate.id === id);
    return Boolean(device?.enrollmentOwner && (device.enabled || allowDisabled) && !device.revoked
      && device.renewalHash && device.renewalExpiresAt && device.renewalExpiresAt > this.now()
      && (policyHash === undefined || device.oidcPolicyHash === policyHash)
      && matchesCredential({ ...device, credentialHash: device.renewalHash }, renewal));
  }
  /** An interrupted revocation can retry after the server already removed
   * this device. The deleted bearer remains unusable for every other action. */
  verifyRevokedNativeRenewal(id: string, renewal: string): boolean {
    const previous = read(this.storage).revokedRenewalHashes?.[id];
    if (!previous || !renewal) return false;
    const candidate = Buffer.from(hash(renewal));
    const stored = Buffer.from(previous);
    return stored.length === candidate.length && timingSafeEqual(stored, candidate);
  }

  /** The verified server owner is resolved from an opaque hash of the OIDC
   * issuer/subject pair; no user identity is exposed in the device list. */
  nativeOwnerKey(id: string): string | null {
    return read(this.storage).devices.find(candidate => candidate.id === id)?.enrollmentOwner ?? null;
  }
  nativeSessionIdentity(id: string, policyHash?: string): { sub: string; email: string; name?: string } | null {
    const device = read(this.storage).devices.find(candidate => candidate.id === id);
    return device?.desktopIdentity && device.enabled && !device.revoked
      && (policyHash === undefined || device.oidcPolicyHash === policyHash)
      ? { ...device.desktopIdentity } : null;
  }
  /** A rotated or revoked native identity must not silently downgrade into a
   * fresh, unowned unattended pairing when its old companion reconnects. */
  wasNativeEnrollmentId(id: string): boolean {
    const state = read(this.storage);
    return Boolean(state.revokedEnrollmentIds?.includes(id)
      || state.devices.some(device => device.id === id && device.enrollmentOwner));
  }
  /**
   * A manually-issued pairing token already is the approval step - it was
   * copied out of this server's own Settings page by someone who can reach
   * it, which is a stronger signal than a disabled-by-default device ever
   * needs restating via a second Trust click. Starts enabled immediately,
   * unlike `registerUnattended`, whose caller never proved they saw a token.
   */
  consumePairing(token: string, name: string, os: string): { device: Omit<RemoteComputerDevice, 'credentialHash'>; credential: string } {
    const state = read(this.storage);
    const pairing = state.pairings.find(candidate => candidate.expiresAt > this.now() && !candidate.used
      && timingSafeEqual(Buffer.from(candidate.hash), Buffer.from(hash(token))));
    if (!pairing) throw new Error('Pairing token is invalid, expired, or already used.');
    pairing.used = true;
    const credential = randomBytes(32).toString('base64url');
    const device: RemoteComputerDevice = {
      id: randomUUID(), name: name.trim().slice(0, 100) || 'Remote computer', os: os.trim().slice(0, 100) || 'unknown',
      enabled: true, revoked: false, credentialHash: hash(credential), publicIdentity: randomBytes(32).toString('base64url'),
      pairedAt: this.now(),
    };
    state.devices.push(device);
    this.save(state);
    return { device: publicDevice(device), credential };
  }
  /**
   * `device-not-registered` and `not-yet-approved` are sentinel messages the
   * hub matches on by exact string, not prose for a human: the companion
   * reconnect flow needs to tell "this credential is permanently dead, drop
   * it and register fresh" apart from "this credential is fine, just not
   * Trusted yet", and the close-frame reason is the only channel back to it.
   */
  authenticate(id: string, credential: string): RemoteComputerDevice {
    const device = read(this.storage).devices.find(candidate => candidate.id === id);
    if (!device || !accessLive(device, this.now()) || !matchesCredential(device, credential)) {
      throw new Error('device-not-registered');
    }
    if (!device.enabled) throw new Error('not-yet-approved');
    return device;
  }

  /** True only for a stored, trusted device credential - the HTTP gate's check. */
  verifyLiveCredential(id: string, credential: string): boolean {
    const device = read(this.storage).devices.find(candidate => candidate.id === id);
    return Boolean(device && device.enabled && !device.revoked && accessLive(device, this.now()) && matchesCredential(device, credential));
  }
  /**
   * Registers a brand-new device without a pairing token, for a companion
   * run with only --server (no --pair): it still starts disabled exactly
   * like a token-paired device, so skipping the token never skips approval
   * - it only skips the step of copying a token out of Settings first. Used
   * both for a genuinely first-ever connection and for a companion that
   * just had its credential rejected (removed/revoked) and is registering
   * fresh instead of being stuck retrying a dead credential forever.
   */
  registerUnattended(name: string, os: string): { device: Omit<RemoteComputerDevice, 'credentialHash'>; credential: string } {
    const state = read(this.storage);
    const credential = randomBytes(32).toString('base64url');
    const device: RemoteComputerDevice = {
      id: randomUUID(), name: name.trim().slice(0, 100) || 'Remote computer', os: os.trim().slice(0, 100) || 'unknown',
      enabled: false, revoked: false, credentialHash: hash(credential), publicIdentity: randomBytes(32).toString('base64url'),
      pairedAt: this.now(),
    };
    state.devices.push(device);
    this.save(state);
    return { device: publicDevice(device), credential };
  }
  /** Bind a socket to the authenticated generation without retaining its raw proof. */
  connectionGrant(id: string) {
    const device = read(this.storage).devices.find(candidate => candidate.id === id);
    const now = this.now();
    if (!device || device.revoked || !accessLive(device, now)) return null;
    return {
      hash: device.credentialHash,
      enabled: device.enabled,
      remaining: device.accessExpiresAt === undefined ? undefined : device.accessExpiresAt - now,
    };
  }
  dispatchable(id: string): RemoteComputerDevice {
    const device = read(this.storage).devices.find(candidate => candidate.id === id);
    if (!device || device.revoked || !device.enabled || !accessLive(device, this.now())) throw new Error('Remote computer device is unavailable.');
    return device;
  }
  update(id: string, patch: { name?: string; enabled?: boolean; readiness?: RemoteCuaReadiness }): void {
    const state = read(this.storage); const device = state.devices.find(candidate => candidate.id === id);
    if (!device) throw new Error('Remote computer device was not found.');
    if (patch.name !== undefined) device.name = patch.name.trim().slice(0, 100) || device.name;
    if (patch.enabled !== undefined) device.enabled = patch.enabled;
    if (patch.readiness !== undefined) { device.readiness = patch.readiness; device.lastSeenAt = this.now(); }
    this.save(state);
  }
  /**
   * Removes a device entirely: an active connection is expected to be
   * dropped by the caller before this runs (its credential stops
   * authenticating the instant the record is gone), and this is distinct
   * from a bare in-memory disconnect, which leaves the device paired so it
   * can reconnect. "Remove" in the UI means gone, not merely revoked -
   * revoked-but-listed devices with no way to re-pair or clear them were
   * confusing clutter, not a real resource worth retaining history for.
   */
  revoke(id: string): void {
    const state = read(this.storage);
    const device = state.devices.find(candidate => candidate.id === id);
    if (!device) throw new Error('Remote computer device was not found.');
    if (device.enrollmentOwner) {
      (state.revokedEnrollmentIds ??= []).push(id);
      if (device.renewalHash) (state.revokedRenewalHashes ??= {})[id] = device.renewalHash;
    }
    state.devices = state.devices.filter(candidate => candidate.id !== id);
    if (state.selectedDeviceId === id) state.selectedDeviceId = undefined;
    this.save(state);
  }
}
