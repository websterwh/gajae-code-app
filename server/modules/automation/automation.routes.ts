import { Router, type Request, type Response } from 'express';

import { GJC_BROWSER_BACKENDS } from '@/gjc-engine.js';
import { oidcEnforcing, readOidcConfig, readSession, revokeDesktopSessions } from '@/modules/oidc/index.js';
import { asyncHandler, routeParam } from '@/shared/utils.js';

import { isBuiltinBrowserBinding } from '../../../shared/builtinBrowserProtocol.js';

import { safeSessionId, type BrowserCommand } from './browser-protocol.js';
import { isAgentDesktopSafeTool } from './agent-desktop-tools.js';
import { isLocalMachineTool } from './local-machine-capability.js';
import { automationService, type AutomationService } from './automation.service.js';
import { discoverLocalDevelopmentUrls } from './local-sites.js';
import { parseAutomationGrantFilter } from './automation-grants.js';
import { DEVICE_CREDENTIAL_HEADER } from './automation-auth.js';
import { getPhoneAdbTunnelStatus, startPhoneAdbTunnel, stopPhoneAdbTunnel } from './phone-control.js';

function errorResponse(response: Response, error: unknown): Response {
  const message = error instanceof Error ? error.message : 'Automation request failed.';
  const status = /not installed|browser_in_use|browser_busy|observation_required|document_changed|viewport_changed|binding_changed|stale/iu.test(message)
    ? 409
    : /not found/iu.test(message)
      ? 404
      : /not available|unavailable|unsupported/iu.test(message)
        ? 501
        : 400;
  return response.status(status).json({ error: message });
}

function sessionId(request: Request, response: Response): string | null {
  const value = request.params.sessionId;
  if (!safeSessionId(value)) {
    response.status(400).json({ error: 'Invalid automation session id.' });
    return null;
  }
  return value;
}

/** Gate an OIDC-enrolled desktop even when the rest of Gajae permits
 * passwordless trusted-LAN access. The unprivileged LAN bypass must not grant
 * remote access to a separate computer or its selected filesystem roots. */
function mayControlDevice(request: Request, response: Response, service: AutomationService, id: string | undefined): boolean {
  if (!id || !service.remoteDevices.needsOidcOwner(id)) return true;
  const config = readOidcConfig();
  const session = oidcEnforcing(config) ? readSession(request.headers.cookie) : null;
  if ((session?.idToken || session?.desktopDeviceId === id) && session?.sub
    && service.remoteDevices.isOidcOwner(id, { issuer: config.issuer, sub: session.sub })) return true;
  response.status(403).json({ error: 'Remote control of this desktop requires its enrolling Pocket ID account.' });
  return false;
}

function registerBrowserRoutes(router: Router, prefix: string, service: AutomationService): void {
  router.get(`${prefix}/:sessionId`, asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    try { response.setHeader('Cache-Control', 'no-store'); response.json(await service.browserState(id)); }
    catch (error) { errorResponse(response, error); }
  }));
  router.post(`${prefix}/:sessionId/open`, asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    try {
      response.json(await service.openBrowser(id, {
        ...(typeof request.body?.url === 'string' ? { url: request.body.url } : {}),
      }));
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  router.post(`${prefix}/:sessionId/command`, asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    try {
      response.json(await service.commandBrowser(id, request.body?.command as BrowserCommand, undefined, request.body?.expected));
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  router.get(`${prefix}/:sessionId/stream`, asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    if (!service.chromium?.available()) { response.sendStatus(404); return; }
    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      if (!response.writableEnded && !response.writableNeedDrain) response.write('\n');
    }, 15_000);
    heartbeat.unref();
    response.once('close', () => { clearInterval(heartbeat); controller.abort(); });
    response.setHeader('Content-Type', 'application/x-ndjson');
    response.setHeader('Cache-Control', 'no-store, no-transform');
    response.setHeader('X-Accel-Buffering', 'no');
    try {
      await service.chromium.streamFrames(id, request.query.width === undefined && request.query.height === undefined ? undefined : { width: Number(request.query.width), height: Number(request.query.height) }, {
        frame: value => {
          if (!response.writableEnded && !response.writableNeedDrain && !controller.signal.aborted) response.write(JSON.stringify(value) + '\n');
        },
        end: () => { if (!response.writableEnded) response.end(); },
      }, controller.signal);
      if (!response.headersSent && !response.writableEnded) response.flushHeaders();
    } catch (error) {
      clearInterval(heartbeat);
      controller.abort();
      if (!response.headersSent) errorResponse(response, error);
      else if (!response.writableEnded) response.end();
    }
  }));
  router.get(`${prefix}/:sessionId/frame`, asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    if (!service.chromium?.available()) { response.sendStatus(404); return; }
    try { response.setHeader('Cache-Control', 'no-store'); response.json(await service.chromium.frame(id, request.query.width === undefined && request.query.height === undefined ? undefined : { width: Number(request.query.width), height: Number(request.query.height) })); }
    catch (error) { errorResponse(response, error); }
  }));
  router.post(`${prefix}/:sessionId/input`, asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    if (!service.chromium?.available()) { response.sendStatus(404); return; }
    if (!isBuiltinBrowserBinding(request.body?.expected)) { response.status(400).json({ error: 'browser_observation_required' }); return; }
    try { response.json(await service.chromium.input(id, request.body?.input ?? {}, request.body.expected)); }
    catch (error) { errorResponse(response, error); }
  }));
  router.delete(`${prefix}/:sessionId`, asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    try {
      response.json(await service.stopSession(id));
    } catch (error) {
      errorResponse(response, error);
    }
  }));
}

export function createBrowserAutomationRouter(service: AutomationService = automationService): Router {
  const router = Router();
  registerBrowserRoutes(router, '', service);
  return router;
}

export function createAutomationRouter(service: AutomationService = automationService): Router {
  const router = Router();
  router.get('/status', asyncHandler(async (_request, response) => {
    try {
      response.json(await service.status());
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  router.get('/phone/adb-tunnel', asyncHandler((_request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json(getPhoneAdbTunnelStatus());
  }));

  router.post('/phone/adb-tunnel', asyncHandler(async (request, response) => {
    response.set('Cache-Control', 'no-store');
    try {
      const listenPort = request.body?.listenPort;
      const targetPort = request.body?.targetPort;
      response.json(await startPhoneAdbTunnel({
        ...(listenPort !== undefined ? { listenPort: Number(listenPort) } : {}),
        ...(targetPort !== undefined ? { targetPort: Number(targetPort) } : {}),
      }));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Invalid ADB tunnel options.' });
    }
  }));

  router.delete('/phone/adb-tunnel', asyncHandler(async (_request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json(await stopPhoneAdbTunnel());
  }));

  // The browser backend GJC sessions start with. Stored as the app's own
  // setting; the worker hands it to the runtime's `browser.backend`.
  router.get('/browser-backend', asyncHandler((_request, response) => {
    const backends = service.browserBackends?.() ?? GJC_BROWSER_BACKENDS;
    response.json({ backend: service.browserBackend.get(), backends });
  }));

  router.put('/browser-backend', asyncHandler((request, response) => {
    try {
      const backends = service.browserBackends?.() ?? GJC_BROWSER_BACKENDS;
      if (request.body?.backend === 'ego' && !backends.includes('ego')) {
        response.status(400).json({ error: 'The ego browser backend is supported only on macOS.' });
        return;
      }
      response.json({ backend: service.browserBackend.set(request.body?.backend), backends });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Invalid browser backend.' });
    }
  }));

  // The master switch is its own read/write pair: pairing a device is not
  // permission to hand a session a computer tool, and turning this off must
  // take effect on the next run without a restart.
  router.get('/computer-use', asyncHandler((_request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json(service.computerUseStatus());
  }));

  router.put('/computer-use', asyncHandler(async (request, response) => {
    if (!mayControlDevice(request, response, service, service.remoteDevices.selectedDeviceId())) return;
    try {
      const enabled = service.setComputerUseEnabled(request.body?.enabled);
      if (enabled) await service.startBridge();
      response.json({ ...service.computerUseStatus() });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Invalid computer use setting.' });
    }
  }));

  router.get('/remote-computers', asyncHandler((_request, response) => {
    // Live connection state: a cached copy would show a device as offline (or
    // still "needs approval") long after the companion reconnected, which read
    // as a page that had to be refreshed to become truthful.
    response.set('Cache-Control', 'no-store');
    const template = process.env.GAJAE_COMPANION_DOWNLOAD_TEMPLATE;
    const devices = service.remoteDevices.list().map(device => ({ ...device, connected: service.remoteComputerHub.isConnected(device.id) }));
    response.json({
      devices, selectedDeviceId: service.remoteDevices.selectedDeviceId(),
      ...(typeof template === 'string' && /^https:\/\//u.test(template) && template.includes('{platform}')
        ? { companionDownloadTemplate: template } : {}),
    });
  }));
  router.post('/remote-computers/pairings', asyncHandler((_request, response) => {
    response.status(201).json(service.remoteDevices.issuePairing());
  }));
  router.post('/remote-computers/enroll', asyncHandler((request, response) => {
    response.set('Cache-Control', 'no-store');
    const config = readOidcConfig();
    const session = oidcEnforcing(config) ? readSession(request.headers.cookie) : null;
    // Local password sign-in uses the same session store and cookie name.
    // Only the OIDC callback records the provider's verified ID token.
    if (!session?.sub || !session.idToken) {
      response.status(401).json({ error: 'An active OIDC sign-in is required.' });
      return;
    }
    // Prevent web content from using the signed-in browser's cookie to enroll.
    if (request.get('X-Gajae-Desktop-Enrollment') !== '1'
      || request.get('Origin') !== undefined || request.get('Sec-Fetch-Site') !== undefined) {
      response.status(403).json({ error: 'Send enrollment from the native desktop client.' });
      return;
    }
    const { deviceId, name, os } = request.body ?? {};
    const credential = request.get(DEVICE_CREDENTIAL_HEADER);
    if (!request.is('application/json') || typeof deviceId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(deviceId)
      || typeof name !== 'string' || typeof os !== 'string'
      || !credential || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u.test(credential)) {
      response.status(400).json({ error: 'Invalid desktop enrollment request.' });
      return;
    }
    const result = service.remoteDevices.enroll({ issuer: config.issuer, sub: session.sub }, { id: deviceId, name, os, credential });
    if (!result) {
      response.status(403).json({ error: 'Desktop enrollment is no longer authorized for this device.' });
      return;
    }
    // The desktop's own Enable remote control switch is the authorization:
    // it must not require enabling another global toggle or picking a device
    // in a different browser session before its first connection can work.
    if (!service.remoteDevices.selectedDeviceId()) service.remoteDevices.select(result.device.id);
    if (!service.computerUseStatus().enabled) service.setComputerUseEnabled(true);
    void service.startBridge().catch(() => {
      // A bridge restart may be unavailable transiently; enrollment remains
      // durable and the next connection/selection can start it again.
    });
    if (result.created) service.remoteComputerHub.notifyDevicesChanged();
    response.status(result.created ? 201 : 200).json({ device: result.device });
  }));
  // Pushes a change notification to every subscribed Settings tab the
  // instant anything in the device list could have moved - connects,
  // disconnects, registers, is approved, or reports readiness - so the
  // client never has to poll on a fixed interval to notice a change.
  router.get('/remote-computers/events', asyncHandler((request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    response.write(':ok\n\n');
    const onChanged = () => { response.write('event: changed\ndata: {}\n\n'); };
    service.remoteComputerHub.events.on('changed', onChanged);
    // Reverse-proxy/idle-timeout keepalive; carries no data of its own.
    // unref() so this timer alone never keeps the process (or a test
    // runner) alive beyond the request/response lifecycle.
    const keepalive = setInterval(() => response.write(':ping\n\n'), 25_000).unref();
    request.on('close', () => {
      clearInterval(keepalive);
      service.remoteComputerHub.events.off('changed', onChanged);
    });
  }));
  router.put('/remote-computers/selected', asyncHandler(async (request, response) => {
    try {
      const id = request.body?.deviceId;
      if (!mayControlDevice(request, response, service, service.remoteDevices.selectedDeviceId())) return;
      if (typeof id === 'string' && !mayControlDevice(request, response, service, id)) return;
      if (id !== undefined && typeof id !== 'string') throw new Error('deviceId must be a string.');
      service.remoteDevices.select(id);
      // The bridge normally opens at process boot and this is then a no-op.
      await service.startBridge();
      response.json({ selectedDeviceId: service.remoteDevices.selectedDeviceId() });
    } catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : 'Invalid remote computer selection.' }); }
  }));
  router.patch('/remote-computers/:deviceId', asyncHandler((request, response) => {
    try {
      const deviceId = routeParam(request.params.deviceId);
      if (!mayControlDevice(request, response, service, deviceId)) return;
      const { name, enabled } = request.body ?? {};
      if (name !== undefined && typeof name !== 'string') throw new Error('name must be a string.');
      if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('enabled must be true or false.');
      service.remoteDevices.update(deviceId, { ...(name !== undefined ? { name } : {}), ...(enabled !== undefined ? { enabled } : {}) });
      // Disabling a device must also abort work already in flight, not just
      // prevent future dispatches. Keeping the authenticated socket alive
      // until its next reconnect would leave desktop actions running after
      // the owner explicitly withdrew permission.
      if (enabled === false) service.remoteComputerHub.disconnect(deviceId, 'disabled');
      // An already-connected pending companion has no other way to learn
      // it was just Trusted - it is not polling anything, and its next
      // hello only happens on reconnect, so push it live instead. This
      // already notifies every subscribed Settings tab too (notifyApproved
      // itself fires the shared 'changed' event); a rename-only update
      // still needs its own notification since notifyApproved only runs
      // when enabled became true.
      if (enabled === true) service.remoteComputerHub.notifyApproved(deviceId);
      else service.remoteComputerHub.notifyDevicesChanged();
      response.json({ devices: service.remoteDevices.list(), selectedDeviceId: service.remoteDevices.selectedDeviceId() });
    } catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : 'Invalid remote computer device.' }); }
  }));
  router.delete('/remote-computers/:deviceId', asyncHandler((request, response) => {
    try {
      const deviceId = routeParam(request.params.deviceId);
      if (!mayControlDevice(request, response, service, deviceId)) return;
      const nativeEnrollment = service.remoteDevices.needsOidcOwner(deviceId);
      service.remoteComputerHub.disconnect(deviceId, 'revoked');
      service.remoteDevices.revoke(deviceId);
      if (nativeEnrollment) revokeDesktopSessions(deviceId);
      service.remoteComputerHub.notifyDevicesChanged();
      response.status(204).end();
    } catch (error) { response.status(404).json({ error: error instanceof Error ? error.message : 'Remote computer device was not found.' }); }
  }));

  router.get('/ego-readiness', asyncHandler((_request, response) => {
    try {
      response.json(service.egoReadiness());
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  // What the agent's ego browser is doing, for one app session. This is the
  // only polled route that may execute the ego CLI, and only while the surface
  // is enabled and the run's backend is ego; the service bounds the rest.
  router.get('/ego-activity', asyncHandler(async (request, response) => {
    const requested = request.query.sessionId;
    if (requested !== undefined && (typeof requested !== 'string' || !safeSessionId(requested))) {
      response.status(400).json({ error: 'Invalid automation session id.' });
      return;
    }
    try {
      // Personal browser state is never cached by a proxy or the client.
      response.set('Cache-Control', 'no-store');
      response.json(await service.egoActivitySnapshot(requested));
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  // One frame of a page this session's own Space is showing. It is served as
  // bytes, never stored, and answers 404 whenever the surface, the opt-in or
  // the attribution does not hold.
  router.get('/ego-activity/frame', asyncHandler(async (request, response) => {
    const requested = request.query.sessionId;
    const spaceId = Number(request.query.space);
    const label = typeof request.query.page === 'string' ? request.query.page : '';
    if (typeof requested !== 'string' || !safeSessionId(requested) || !Number.isSafeInteger(spaceId) || spaceId <= 0 || !label) {
      response.status(400).json({ error: 'Invalid ego frame request.' });
      return;
    }
    try {
      const frame = await service.egoActivityFrame(requested, spaceId, label);
      if (!frame) {
        response.status(404).json({ error: 'No ego frame is available.' });
        return;
      }
      response.set('Cache-Control', 'no-store');
      response.type('image/jpeg').send(frame.jpeg);
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  // The opt-ins themselves: rendering a logged-in personal browser is never on
  // by default and is never turned on by a run. The picture is its own switch,
  // because agreeing to see an address is not agreeing to see the page.
  router.put('/ego-activity', asyncHandler((request, response) => {
    try {
      const body = request.body ?? {};
      const result: Record<string, boolean> = {};
      if ('enabled' in body) result.enabled = service.egoActivity.set(body.enabled);
      if ('frames' in body) result.frames = service.egoActivity.setFrames(body.frames);
      if (Object.keys(result).length === 0) {
        response.status(400).json({ error: 'Nothing to update.' });
        return;
      }
      response.json(result);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Invalid ego activity setting.' });
    }
  }));

  // Deliberately POST: only an explicit user action may execute the two
  // documented, bounded ego-browser checks.
  router.post('/ego-readiness/test', asyncHandler(async (_request, response) => {
    try {
      response.json(await service.testEgoConnection());
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  router.get('/local-sites', asyncHandler(async (request, response) => {
    try {
      const localPort = request.socket.localPort;
      response.json({
        urls: await discoverLocalDevelopmentUrls(new Set(localPort ? [localPort] : [])),
      });
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  router.post('/computer/:sessionId/call', asyncHandler(async (request, response) => {
    const id = sessionId(request, response);
    if (!id) return;
    const target = typeof request.body?.deviceId === 'string' ? request.body.deviceId : service.remoteDevices.selectedDeviceId();
    if (!mayControlDevice(request, response, service, target)) return;
    const tool = request.body?.tool;
    if (!isAgentDesktopSafeTool(tool) && !isLocalMachineTool(tool)) {
      response.status(400).json({ error: 'Unsupported computer tool.' });
      return;
    }
    try {
      response.json(await service.callComputer(
        id, tool, request.body?.arguments ?? {}, undefined,
        typeof request.body?.deviceId === 'string' ? request.body.deviceId : undefined,
      ));
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  router.get('/grants', asyncHandler((request, response) => {
    const id = typeof request.query.sessionId === 'string' && safeSessionId(request.query.sessionId)
      ? request.query.sessionId
      : undefined;
    response.json(service.grants.list(id));
  }));

  router.post('/grants', asyncHandler((request, response) => {
    const { kind, value, scope, sessionId: requestedSessionId } = request.body ?? {};
    if (kind === 'application' && !mayControlDevice(request, response, service, service.remoteDevices.selectedDeviceId())) return;
    if ((kind !== 'origin' && kind !== 'application') || (scope !== 'session' && scope !== 'always')
        || typeof value !== 'string' || !value || value.length > 512
        || (scope === 'session' && !safeSessionId(requestedSessionId))) {
      response.status(400).json({ error: 'Invalid automation grant.' });
      return;
    }
    try {
      service.grant({ kind, value, scope, ...(scope === 'session' ? { sessionId: requestedSessionId } : {}) });
      response.json(service.grants.list(scope === 'session' ? requestedSessionId : undefined));
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  router.delete('/grants', asyncHandler((request, response) => {
    if (!mayControlDevice(request, response, service, service.remoteDevices.selectedDeviceId())) return;
    try {
      const filter = parseAutomationGrantFilter(request.body ?? {});
      service.grants.revoke(filter);
      response.json(service.grants.list(filter.sessionId));
    } catch (error) {
      errorResponse(response, error);
    }
  }));

  return router;
}

export default createAutomationRouter();
