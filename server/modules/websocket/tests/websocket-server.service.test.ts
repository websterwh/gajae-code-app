import assert from 'node:assert/strict';
import test from 'node:test';

import { isEncryptedRemoteCuaUpgrade, isRemoteComputerPath } from '@/modules/websocket/services/websocket-server.service.js';

/*
 * The /remote upgrade exchanges a device's long-lived credential, so it
 * must run over an actually-encrypted transport. A reverse proxy terminating
 * TLS and forwarding plain HTTP is a normal, secure deployment shape and must
 * still be accepted - but x-forwarded-proto is attacker-controllable on any
 * request that reaches this process directly, so it counts only when the peer
 * that sent it is loopback or explicitly trusted.
 */

const PROXY = '172.18.0.2';
const PUBLIC_CLIENT = '203.0.113.9';

const upgrade = (headers: Record<string, string>, encrypted = false, remoteAddress = PROXY) => ({
  req: { headers, socket: { encrypted, remoteAddress } },
});

test('the companion routes only on /remote', () => {
  assert.equal(isRemoteComputerPath('/remote'), true);
  assert.equal(isRemoteComputerPath('/remote-host'), false);
  assert.equal(isRemoteComputerPath(null), false);
});

test('a directly encrypted socket is accepted with no configuration', () => {
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: 'gjc.example' }, true), {}), true);
});

test('plain HTTP in production is rejected', () => {
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: 'gjc.example' }), { nodeEnv: 'production' }), false);
});

test('plaintext is accepted from a client on this machine, outside production only', () => {
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: 'localhost' }, false, '127.0.0.1'), {}), true);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: 'localhost' }, false, '::1'), {}), true);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: '::ffff:127.0.0.1' }, false, '::ffff:127.0.0.1'), {}), true);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: '127.0.0.1' }, false, '127.0.0.1'), { nodeEnv: 'production' }), false);
});

test('a Host header cannot make a remote plaintext upgrade look local', () => {
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: 'localhost' }), {}), false);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: '127.0.0.1' }, false, '192.168.1.20'), {}), false);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade({ host: 'localhost' }, false, '203.0.113.9'), {}), false);
});

test('only loopback and explicitly trusted TLS-terminating proxies may vouch for https', () => {
  const headers = { host: 'gjc.example', 'x-forwarded-proto': 'https' };
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers), { nodeEnv: 'production' }), false);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers), { nodeEnv: 'production', trustedProxies: PROXY }), true);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers, false, '127.0.0.1'), {}), true);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers, false, '::ffff:192.168.1.2'), {}), false);
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers, false, '::ffff:192.168.1.2'), { trustedProxies: '192.168.1.2' }), true);
});

test('the same header from a remote peer is just something the client wrote', () => {
  const headers = { host: 'gjc.example', 'x-forwarded-proto': 'https' };
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers, false, PUBLIC_CLIENT), {}), false);
});

test('a forwarded proto other than https is not encryption', () => {
  const headers = { host: 'gjc.example', 'x-forwarded-proto': 'http' };
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers), {}), false);
});

test('a multi-hop forwarded-proto list is read from its first, closest-to-proxy entry', () => {
  const headers = { host: 'gjc.example', 'x-forwarded-proto': 'https, http' };
  assert.equal(isEncryptedRemoteCuaUpgrade(upgrade(headers), { trustedProxies: PROXY }), true);
});
