import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import { RemoteComputerDeviceRegistry } from './remote-computer-devices.js';

function storage() {
  const values = new Map<string, string>();
  return { values, get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => values.set(key, value) };
}

test('pairing tokens expire, consume once, and never persist credentials', () => {
  let now = 100;
  const values = storage();
  const registry = new RemoteComputerDeviceRegistry(values, () => now);
  const pairing = registry.issuePairing();
  const paired = registry.consumePairing(pairing.token, 'Laptop', 'linux');
  // A manually-issued token already proves the approval step (copied out
  // of this server's own Settings page), so a token-paired device starts
  // enabled immediately, unlike an unattended --server-only registration.
  assert.equal(paired.device.enabled, true);
  assert.equal(JSON.stringify([...values.values.values()]).includes(paired.credential), false);
  assert.throws(() => registry.consumePairing(pairing.token, 'Laptop', 'linux'), /invalid, expired, or already used/u);
  const expired = registry.issuePairing(); now += 10 * 60_001;
  assert.throws(() => registry.consumePairing(expired.token, 'Laptop', 'linux'), /invalid, expired, or already used/u);
});

test('a token-paired device authenticates immediately; an untrusted one is not-yet-approved, not dead', () => {
  const registry = new RemoteComputerDeviceRegistry(storage());
  const paired = registry.consumePairing(registry.issuePairing().token, 'Laptop', 'linux');
  assert.equal(registry.authenticate(paired.device.id, paired.credential).id, paired.device.id);
  registry.update(paired.device.id, { enabled: false });
  assert.throws(() => registry.authenticate(paired.device.id, paired.credential), /not-yet-approved/u);
  registry.update(paired.device.id, { enabled: true });
  assert.equal(registry.authenticate(paired.device.id, paired.credential).id, paired.device.id);
  registry.select(paired.device.id);
  registry.revoke(paired.device.id);
  assert.equal(registry.selectedDeviceId(), undefined);
  assert.throws(() => registry.dispatchable(paired.device.id), /unavailable/u);
  assert.throws(() => registry.authenticate(paired.device.id, paired.credential), /device-not-registered/u);
});

test('registerUnattended creates a disabled device without a pairing token', () => {
  const registry = new RemoteComputerDeviceRegistry(storage());
  const registered = registry.registerUnattended('Desktop', 'linux');
  assert.equal(registered.device.enabled, false);
  assert.throws(() => registry.authenticate(registered.device.id, registered.credential), /not-yet-approved/u);
  registry.update(registered.device.id, { enabled: true });
  assert.equal(registry.authenticate(registered.device.id, registered.credential).id, registered.device.id);
});

test('the live-credential check is the same definition the hub authenticates with', () => {
  const registry = new RemoteComputerDeviceRegistry(storage());
  const paired = registry.consumePairing(registry.issuePairing().token, 'Laptop', 'linux');
  assert.equal(registry.verifyLiveCredential(paired.device.id, paired.credential), true);
  assert.equal(registry.verifyLiveCredential(paired.device.id, 'wrong'), false);
  assert.equal(registry.verifyLiveCredential('missing', paired.credential), false);
  // A pending device authenticates as not-yet-approved, but its credential is
  // not live enough to open the HTTP automation gate.
  registry.update(paired.device.id, { enabled: false });
  assert.equal(registry.verifyLiveCredential(paired.device.id, paired.credential), false);
  registry.update(paired.device.id, { enabled: true });
  registry.revoke(paired.device.id);
  assert.equal(registry.verifyLiveCredential(paired.device.id, paired.credential), false);
});

test('removing a device actually drops it from the list, not just marks it revoked', () => {
  const registry = new RemoteComputerDeviceRegistry(storage());
  const paired = registry.consumePairing(registry.issuePairing().token, 'Laptop', 'linux');
  assert.equal(registry.list().length, 1);
  registry.revoke(paired.device.id);
  assert.deepEqual(registry.list(), []);
  assert.throws(() => registry.update(paired.device.id, { enabled: true }), /was not found/u);
  assert.throws(() => registry.revoke(paired.device.id), /was not found/u);
});

test('system-browser enrolled credentials rotate independently and expire without weakening owner isolation', () => {
  let now = 1_800_000_000_000;
  const values = storage();
  const registry = new RemoteComputerDeviceRegistry(values, () => now);
  const id = randomUUID();
  const access = randomBytes(32).toString('base64url');
  const renewal = randomBytes(32).toString('base64url');
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const owner = { issuer: 'https://pocket.example', sub: 'owner-1' };
  const enrolled = registry.enrollNativeHashed(owner, {
    id, name: 'Laptop', os: 'darwin',
    credentialHash: hash(access), renewalHash: hash(renewal), policyHash: 'policy-a',
    identity: { sub: owner.sub, email: 'owner@example.test', name: 'Owner' },
  });
  assert.equal(enrolled?.device.id, id);
  assert.equal(registry.verifyLiveCredential(id, access), true);
  assert.equal(registry.isOidcOwner(id, owner), true);
  assert.equal(registry.isOidcOwner(id, { ...owner, sub: 'someone-else' }), false);
  assert.deepEqual(registry.nativeSessionIdentity(id), { sub: owner.sub, email: 'owner@example.test', name: 'Owner' });
  assert.equal(registry.verifyNativeRenewal(id, renewal, 'wrong-policy'), false);
  assert.equal(registry.verifyNativeRenewal(id, renewal, 'policy-a'), true);
  const publicJson = JSON.stringify(registry.list());
  assert.equal(publicJson.includes('owner@example.test'), false);
  assert.equal(publicJson.includes(hash(renewal)), false);
  const otherAccess = randomBytes(32).toString('base64url');
  const otherRenewal = randomBytes(32).toString('base64url');
  assert.equal(registry.renewNative(id, 'wrong', {
    credential: hash(otherAccess), renewalCredential: hash(otherRenewal), policyHash: 'policy-a',
  }), null);
  assert.ok(registry.renewNative(id, renewal, {
    credential: hash(otherAccess), renewalCredential: hash(otherRenewal), policyHash: 'policy-a',
  }));
  assert.equal(registry.verifyLiveCredential(id, access), false, 'old access bearer is invalidated immediately');
  assert.equal(registry.verifyNativeRenewal(id, renewal, 'policy-a'), false, 'old renewal proof is invalidated immediately');
  assert.equal(registry.verifyLiveCredential(id, otherAccess), true);
  now += 25 * 60 * 60 * 1000;
  assert.equal(registry.verifyLiveCredential(id, otherAccess), false, 'access expires independently');
  assert.throws(() => registry.dispatchable(id), /unavailable/u);
  assert.equal(registry.verifyNativeRenewal(id, otherRenewal, 'policy-a'), true, 'renewal survives access expiry');
  registry.revoke(id);
  assert.equal(registry.verifyNativeRenewal(id, otherRenewal, 'policy-a'), false, 'revocation prevents renewal');
  assert.equal(registry.verifyRevokedNativeRenewal(id, otherRenewal), true, 'lost native revoke acknowledgments can be retried');
  assert.equal(registry.verifyRevokedNativeRenewal(id, renewal), false, 'rotated proof cannot confirm revocation');
  assert.equal(registry.enrollNativeHashed(owner, {
    id, name: 'Laptop', os: 'darwin', credentialHash: hash(access),
    renewalHash: hash(renewal), policyHash: 'policy-a',
    identity: { sub: owner.sub, email: 'owner@example.test' },
  }), null, 'a revoked installation cannot silently re-enroll with the same id');
});

test('a fresh Pocket ID approval renews an offline native registration in place without duplicating it', () => {
  const values = storage();
  const registry = new RemoteComputerDeviceRegistry(values, () => 1_900_000_000_000);
  const owner = { issuer: 'https://pocket.example', sub: 'owner-stable' };
  const id = randomUUID();
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const oldAccess = randomBytes(32).toString('base64url');
  const oldRenewal = randomBytes(32).toString('base64url');
  const original = registry.enrollNativeHashed(owner, {
    id, name: 'William MacBook', os: 'darwin', credentialHash: hash(oldAccess),
    renewalHash: hash(oldRenewal), policyHash: 'policy-1',
    identity: { sub: owner.sub, email: 'owner@example.test' },
  });
  assert.ok(original);
  const originalPublicIdentity = original.device.publicIdentity;
  const nextAccess = randomBytes(32).toString('base64url');
  const nextRenewal = randomBytes(32).toString('base64url');
  const renewed = registry.enrollNativeHashed(owner, {
    id, name: 'William MacBook', os: 'darwin', credentialHash: hash(nextAccess),
    renewalHash: hash(nextRenewal), policyHash: 'policy-2',
    identity: { sub: owner.sub, email: 'owner@example.test' },
  });
  assert.equal(renewed?.device.id, id);
  assert.equal(renewed?.device.publicIdentity, originalPublicIdentity);
  assert.equal(registry.list().length, 1, 're-enrollment must not create a second device');
  assert.equal(registry.verifyLiveCredential(id, oldAccess), false, 'old offline access proof is retired');
  assert.equal(registry.verifyNativeRenewal(id, oldRenewal), false, 'old renewal proof is retired');
  assert.equal(registry.verifyLiveCredential(id, nextAccess), true);
  assert.equal(registry.verifyNativeRenewal(id, nextRenewal, 'policy-2'), true);
  assert.equal(registry.enrollNativeHashed({ ...owner, sub: 'different-owner' }, {
    id, name: 'William MacBook', os: 'darwin', credentialHash: hash(oldAccess),
    renewalHash: hash(oldRenewal), policyHash: 'policy-1',
    identity: { sub: 'different-owner', email: 'other@example.test' },
  }), null, 'another account cannot take over a known device ID');
  registry.update(id, { enabled: false });
  assert.equal(registry.enrollNativeHashed(owner, {
    id, name: 'William MacBook', os: 'darwin', credentialHash: hash(oldAccess),
    renewalHash: hash(oldRenewal), policyHash: 'policy-1',
    identity: { sub: owner.sub, email: 'owner@example.test' },
  }), null, 'an explicitly disabled registration is not silently re-enabled');
});

test('Pocket ID approval upgrades an existing legacy companion in place only with its old bearer proof', () => {
  const registry = new RemoteComputerDeviceRegistry(storage(), () => 1_910_000_000_000);
  const owner = { issuer: 'https://pocket.example', sub: 'legacy-owner' };
  const legacy = registry.consumePairing(registry.issuePairing().token, 'Williams MacBook', 'darwin');
  registry.select(legacy.device.id);
  const originalPublicIdentity = legacy.device.publicIdentity;
  const originalPairedAt = legacy.device.pairedAt;
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const nextAccess = randomBytes(32).toString('base64url');
  const nextRenewal = randomBytes(32).toString('base64url');
  const input = {
    id: legacy.device.id, name: 'Williams MacBook', os: 'darwin',
    credentialHash: hash(nextAccess), renewalHash: hash(nextRenewal),
    policyHash: 'policy-migrated',
    identity: { sub: owner.sub, email: 'owner@example.test' },
  };

  assert.equal(registry.enrollNativeHashed(owner, input), null, 'an ID alone cannot adopt a legacy registration');
  assert.equal(registry.enrollNativeHashed(owner, {
    ...input, legacyCredentialHash: hash('not-the-old-bearer'),
  }), null, 'a wrong legacy proof cannot adopt the registration');

  const migrated = registry.enrollNativeHashed(owner, {
    ...input, legacyCredentialHash: hash(legacy.credential),
  });
  assert.equal(migrated?.device.id, legacy.device.id);
  assert.equal(migrated?.device.publicIdentity, originalPublicIdentity);
  assert.equal(migrated?.device.pairedAt, originalPairedAt);
  assert.equal(registry.list().length, 1, 'migration must not create a duplicate device');
  assert.equal(registry.selectedDeviceId(), legacy.device.id, 'selection survives the in-place migration');
  assert.equal(registry.verifyLiveCredential(legacy.device.id, legacy.credential), false, 'legacy bearer is retired');
  assert.equal(registry.verifyLiveCredential(legacy.device.id, nextAccess), true);
  assert.equal(registry.verifyNativeRenewal(legacy.device.id, nextRenewal, 'policy-migrated'), true);
  assert.equal(registry.isOidcOwner(legacy.device.id, owner), true);

  assert.equal(registry.enrollNativeHashed({ ...owner, sub: 'other-owner' }, {
    ...input, legacyCredentialHash: hash(legacy.credential),
  }), null, 'another Pocket ID owner cannot take over the migrated device');

  const disabled = registry.consumePairing(registry.issuePairing().token, 'Disabled legacy device', 'darwin');
  registry.update(disabled.device.id, { enabled: false });
  assert.equal(registry.enrollNativeHashed(owner, {
    ...input, id: disabled.device.id, legacyCredentialHash: hash(disabled.credential),
  }), null, 'an explicitly disabled legacy registration is not silently re-enabled');
});
