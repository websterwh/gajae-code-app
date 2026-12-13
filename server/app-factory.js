import http from 'node:http';

import cors from 'cors';
import express from 'express';

import { parseAllowedHosts } from '../shared/networkHosts.js';
import { isDesktopNativeCommand } from '../shared/desktopRestartProtocol.js';

import { createDesktopAuth, DESKTOP_BOOTSTRAP_PATH } from './middleware/desktop-auth.js';
import { admitsWithoutSession, hasSessionCookie, isTrustedProxy } from './modules/oidc/index.js';
import { createWebSocketServer } from './modules/websocket/index.js';
import { createGjcJobsRouter } from './routes/gjc-jobs.js';
import { createDesktopUiPreferencesRouter } from './routes/desktop-ui-preferences.js';
import { appConfigDb } from './modules/database/index.js';
import { isAllowedRequestOrigin } from './shared/request-origin.js';
import { asyncHandler } from './shared/utils.js';

/**
 * Builds the production GJC HTTP and WebSocket composition with explicit
 * dependencies so integration tests exercise the same route and gateway.
 */
export function createGjcAppFactory({
  authority,
  orchestrator,
  gitService,
  projection,
  terminalNotificationAdapter,
  authenticateWebSocket,
  authenticateGjcRoute,
  validateApiKey,
  authenticateApiBeforeBody = undefined,
  chat,
  shell,
  voice = undefined,
  desktopUpdateRelay = undefined,
  desktopUiPreferencesStore = appConfigDb,
  desktopRestartAdmission = /** @type {import('./shared/interfaces.js').DesktopWorkAdmission | undefined} */ (undefined),
}) {
  orchestrator.deps.broadcast = (jobId, event) => {
    try { projection.publish(jobId, event); } catch { /* Durable replay recovers isolated websocket fan-out failures. */ }
    try { terminalNotificationAdapter?.onCommittedEvent(jobId, event); } catch { /* Notification delivery is isolated from durable job state. */ }
  };
  void terminalNotificationAdapter?.startupCatchUp().catch(() => {});

  const app = express();
  // One server-owned object is shared by routes mounted here and later by
  // index.js, and by every message on already-connected chat/terminal sockets.
  app.locals.desktopRestartAdmission = desktopRestartAdmission;
  // Trust only the immediate, explicitly configured forwarding peer (or loopback).
  app.set('trust proxy', (address, hop) => hop === 0 && isTrustedProxy(address));
  // Baseline headers for every response, including API errors and files. The
  // SPA shell adds its own frame-ancestors CSP on top of these.
  app.use((_request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  const server = http.createServer(app);
  const desktopAuth = createDesktopAuth({ server });
  const wss = createWebSocketServer(server, {
    verifyClient: {
      authenticateWebSocket,
      desktopAuth,
      desktopRestartAdmission,
      // The upgrade cannot use HTTP middleware, so it consults the gate's own
      // cookie reader and admission rule instead of re-implementing either. The
      // earlier restatement dropped the local-access and NO_AUTH bypasses, so a
      // LAN deployment had a fully working app and a 401 on every `/ws`
      // handshake - which the client can only report as "Connection lost".
      hasSession: hasSessionCookie,
      sessionRequired: (request) => !admitsWithoutSession(request),
    },
    chat: { ...chat, desktopRestartAdmission },
    shell: { ...shell, desktopRestartAdmission },
    voice,
  });
  app.locals.wss = wss;

  // The owner is implicit, so reaching the API is the whole of being authorized
  // to use it. A cross-origin `fetch` is *sent* regardless of CORS - CORS only
  // decides whether the caller may read the reply - so a hostile page could
  // otherwise start turns and delete sessions on a loopback-bound server, and
  // read every project and transcript besides. Rejecting the request is the
  // check; the CORS headers below merely stop describing this as public.
  const originPolicy = (request) => ({
    hostHeader: request.headers.host,
    allowedHosts: parseAllowedHosts(process.env.ALLOWED_HOSTS),
  });
  app.use(desktopAuth.corsOptions
    ? cors(desktopAuth.corsOptions)
    // The delegate form is what gives the decision the request's Host, which is
    // what makes the dev client on another port work without opening the door
    // to every other origin.
    : cors((request, callback) => callback(null, {
      origin: isAllowedRequestOrigin(request.headers.origin, originPolicy(request)),
    })));
  app.use((request, response, next) => {
    if (isAllowedRequestOrigin(request.headers.origin, originPolicy(request))) {
      return next();
    }
    console.log('[WARN] Request rejected for origin:', request.headers.origin);
    return response.status(403).json({ error: 'Forbidden origin' });
  });
  if (desktopAuth.enabled) {
    app.get(DESKTOP_BOOTSTRAP_PATH, desktopAuth.bootstrap);
    // Only the native supervisor knows this separate per-launch credential;
    // it is stripped from GJC workers and never injected into a webview.
    // This endpoint requests an orderly shutdown before the native process
    // tree is reaped, including on platforms without POSIX process signals.
    app.post('/desktop/shutdown', desktopAuth.authenticateSupervisor, (_request, response) => {
      response.status(202).json({ ok: true });
      response.once('finish', () => {
        setImmediate(() => {
          const shutdown = app.locals.desktopShutdown;
          if (typeof shutdown === 'function') {
            void Promise.resolve(shutdown()).catch((error) => {
              console.error('[Desktop] Supervisor shutdown failed:', error?.message || error);
            });
          }
        });
      });
    });
    app.use((request, response, next) => {
      if (request.path === '/health') {
        return next();
      }
      return request.path === '/api' || request.path.startsWith('/api/')
        ? desktopAuth.authenticateHttp(request, response, next)
        : desktopAuth.authenticatePage(request, response, next);
    });
  }
  // The sign-in form authenticates itself with the local password or the key
  // it is asking for, so the deployment-key middleware cannot run before it:
  // a password that is not the key would be refused before the form could
  // check it. Every other /api route keeps the key check.
  app.use('/api', (request, response, next) => (
    (request.method === 'POST' && request.path === '/auth/local/login')
      || (request.method === 'GET' && /^\/auth\/oidc\/(?:status|start|callback)$/u.test(request.path))
      ? next() : validateApiKey(request, response, next)
  ));
  // Reject unauthorized API calls before allocating their body. The same
  // production gate is still applied later to pages and route dispatch.
  if (authenticateApiBeforeBody) {
    app.use((request, response, next) => /^\/api(?:\/|$)/iu.test(request.path)
      ? authenticateApiBeforeBody(request, response, next) : next());
  }
  const jsonType = (req) => {
    const contentType = req.headers['content-type'] || '';
    return !contentType.includes('multipart/form-data') && contentType.includes('json');
  };
  // Sign-in and authentication settings use small strings, not attachments.
  app.use('/api/auth', express.json({ limit: '64kb', type: jsonType }));
  app.use('/api/auth', express.urlencoded({ limit: '64kb', extended: true }));
  app.use(express.json({ limit: '50mb', type: jsonType }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));
  if (desktopAuth.enabled) {
    app.use('/api/desktop/ui-preferences', createDesktopUiPreferencesRouter({ configStore: desktopUiPreferencesStore }));
  }
  app.post('/api/desktop/update', (request, response) => {
    response.set('Cache-Control', 'no-store');
    if (!desktopAuth.enabled || !desktopUpdateRelay?.isAvailable()) return response.status(404).json({ error: 'updater_unavailable' });
    if (request.headers.origin !== desktopAuth.expectedOrigin()
      || typeof request.headers['x-gajae-update-view'] !== 'string') return response.status(403).json({ error: 'updater_unauthorized' });
    if (!isDesktopNativeCommand(request.body)) return response.status(400).json({ error: 'updater_invalid_command' });
    void desktopUpdateRelay.request(request.body, request.headers['x-gajae-update-view'], request.headers.origin)
      .then((snapshot) => { if (!response.destroyed) response.json(snapshot); })
      .catch((error) => { if (!response.destroyed) response.status(error.message === 'updater_unauthorized' ? 403 : 503).json({ error: /^[a-z_]{1,64}$/.test(error.message) ? error.message : 'updater_unavailable' }); });
  });
  // Authentication may create the implicit owner. Acquire before downstream
  // middleware as well as within each handler. The nested handler lease owns
  // its async lifetime; this outer lease alone is never completion evidence.
  app.use('/api', asyncHandler((_request, _response, next) => next()));
  app.use('/api/gjc', authenticateGjcRoute, createGjcJobsRouter({ authority, orchestrator, gitService }));

  return { app, server, wss };
}
