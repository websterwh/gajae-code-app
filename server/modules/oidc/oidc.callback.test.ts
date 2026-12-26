import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { closeConnection } from '@/modules/database/index.js';

import { mergeOidcConfig, writeOidcConfig } from './oidc.config.js';
import { createOidcGate, createOidcRouter } from './oidc.routes.js';
import { TRANSACTION_COOKIE } from './oidc.sessions.js';

const HTML_ACCEPT = { Accept: 'text/html' };

/** Minimal discovery-only issuer: these tests never reach the token endpoint. */
function startIssuer(): Promise<{ issuer: string; server: Server }> {
  return new Promise((resolve) => {
    const server = createServer((request, response) => {
      const issuer = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      if (request.url === '/.well-known/openid-configuration') {
        response.setHeader('content-type', 'application/json');
        return response.end(JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        }));
      }
      response.statusCode = 404;
      return response.end('{}');
    });
    server.listen(0, '127.0.0.1', () => resolve({
      issuer: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      server,
    }));
  });
}

async function serveCallbackHarness(t: { after: (fn: () => Promise<void> | void) => void }) {
  const directory = await mkdtemp(join(tmpdir(), 'gajae-oidc-callback-'));
  const previousDb = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = join(directory, 'auth.sqlite');
  const { issuer, server: issuerServer } = await startIssuer();
  const app = express();
  app.use('/api/auth/oidc', createOidcRouter());
  app.use(createOidcGate());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  writeOidcConfig(mergeOidcConfig({
    enabled: true, allowLocal: false, issuer, clientId: 'test-client',
    clientSecret: 'test-secret', allowedGroups: ['everyone'],
  }));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await new Promise<void>((resolve, reject) => issuerServer.close((error) => (error ? reject(error) : resolve())));
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    await rm(directory, { recursive: true, force: true });
  });
  return { origin, issuer };
}

test('signed-out browser visits go directly through SSO, but API requests still get 401', async (t) => {
  const { origin, issuer } = await serveCallbackHarness(t);
  for (const path of ['/', '/?project=a%26b&view=chat', '/session/123']) {
    const visit = await fetch(origin + path, { headers: HTML_ACCEPT, redirect: 'manual' });
    assert.equal(visit.status, 302);
    const start = visit.headers.get('location');
    assert.equal(start, `/api/auth/oidc/start?returnTo=${encodeURIComponent(path)}`);
    const redirect = await fetch(origin + start, { headers: HTML_ACCEPT, redirect: 'manual' });
    assert.equal(redirect.status, 302);
    const authorize = new URL(redirect.headers.get('location')!);
    assert.equal(authorize.origin + authorize.pathname, `${issuer}/authorize`);
    assert.equal(authorize.searchParams.has('prompt'), false);
  }
  const api = await fetch(`${origin}/api/projects`, { redirect: 'manual' });
  assert.equal(api.status, 401);
  assert.equal(api.headers.get('location'), null);
});

test('a stale callback (no transaction cookie) silently retries once through the provider for a browser navigation', async (t) => {
  const { origin } = await serveCallbackHarness(t);

  const first = await fetch(`${origin}/api/auth/oidc/callback?state=x&code=y`, { headers: HTML_ACCEPT, redirect: 'manual' });
  assert.equal(first.status, 302, 'the first failure is a silent retry, not an error page');
  assert.ok(first.headers.get('location')?.startsWith('/api/auth/oidc/start?'));
  const retryCookie = first.headers.getSetCookie().find((value) => value.startsWith('gajae_oidc_cb_retry='));
  assert.ok(retryCookie, 'a marker cookie records that one retry was already spent');

  // A second consecutive failure (replaying the same missing-transaction
  // state, now carrying the marker) must not loop forever against a provider
  // that is actually broken: it shows the real sign-in page with an error.
  const second = await fetch(`${origin}/api/auth/oidc/callback?state=x&code=y`, {
    headers: { ...HTML_ACCEPT, Cookie: retryCookie!.split(';')[0]! },
    redirect: 'manual',
  });
  assert.equal(second.status, 302);
  const location = second.headers.get('location');
  assert.ok(location?.startsWith('/login?'));
  assert.match(decodeURIComponent(location!), /expired. Start again/);
});

test('a non-HTML callback request still gets the structured JSON error, not a redirect', async (t) => {
  const { origin } = await serveCallbackHarness(t);
  const response = await fetch(`${origin}/api/auth/oidc/callback?state=x&code=y`, { redirect: 'manual' });
  assert.equal(response.status, 400);
  const body = await response.json() as { success: boolean; error: { code: string } };
  assert.equal(body.success, false);
  assert.equal(body.error.code, 'OIDC_STATE_INVALID');
});

test('a mismatched state after a live transaction redirects to the real sign-in page with its message, not a raw JSON page', async (t) => {
  const { origin } = await serveCallbackHarness(t);
  const start = await fetch(`${origin}/api/auth/oidc/start`, { headers: HTML_ACCEPT, redirect: 'manual' });
  assert.equal(start.status, 302);
  const txCookie = start.headers.getSetCookie().find((value) => value.startsWith(`${TRANSACTION_COOKIE}=`));
  assert.ok(txCookie);

  // Replaying with the live transaction cookie but a bad state goes through
  // one silent retry first, exactly like the missing-transaction case.
  const retried = await fetch(`${origin}/api/auth/oidc/callback?state=wrong&code=present`, {
    headers: { ...HTML_ACCEPT, Cookie: txCookie!.split(';')[0]! },
    redirect: 'manual',
  });
  assert.equal(retried.status, 302);
  assert.ok(retried.headers.get('location')?.startsWith('/api/auth/oidc/start?'));
  const retryCookie = retried.headers.getSetCookie().find((value) => value.startsWith('gajae_oidc_cb_retry='));
  assert.ok(retryCookie);

  const again = await fetch(`${origin}/api/auth/oidc/callback?state=wrong&code=present`, {
    headers: { ...HTML_ACCEPT, Cookie: [txCookie!.split(';')[0], retryCookie!.split(';')[0]].join('; ') },
    redirect: 'manual',
  });
  assert.equal(again.status, 302);
  const location = again.headers.get('location');
  assert.ok(location?.startsWith('/login?'));
  assert.match(decodeURIComponent(location!), /sign-in state did not match/);
});

test('the identity provider\'s own error= redirects straight to the sign-in page with the provider\'s message', async (t) => {
  const { origin } = await serveCallbackHarness(t);
  const start = await fetch(`${origin}/api/auth/oidc/start`, { headers: HTML_ACCEPT, redirect: 'manual' });
  const txCookie = start.headers.getSetCookie().find((value) => value.startsWith(`${TRANSACTION_COOKIE}=`))!.split(';')[0]!;

  const response = await fetch(`${origin}/api/auth/oidc/callback?error=access_denied&error_description=User+cancelled`, {
    headers: { ...HTML_ACCEPT, Cookie: txCookie },
    redirect: 'manual',
  });
  assert.equal(response.status, 302, 'a provider-reported error is never retried');
  const location = response.headers.get('location');
  assert.ok(location?.startsWith('/login?'));
  assert.match(decodeURIComponent(location!), /User cancelled/);
});
