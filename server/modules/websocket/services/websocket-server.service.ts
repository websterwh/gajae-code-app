import type { Server as HttpServer } from 'node:http';

import { WebSocketServer, type VerifyClientCallbackSync, type WebSocket } from 'ws';

import { handleDesktopNotificationsConnection } from '@/modules/notifications/index.js';
import { automationService, handlePhoneConnection } from '@/modules/automation/index.js';
import { isTrustedProxy } from '@/modules/oidc/index.js';
import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { handleShellConnection } from '@/modules/websocket/services/shell-websocket.service.js';
import { hasLiveWebSocketCredential, verifyWebSocketClient } from '@/modules/websocket/services/websocket-auth.service.js';
import { startHeartbeat } from '@/modules/websocket/services/websocket-heartbeat.service.js';
import { isLoopbackAddress, stripMappedV4 } from '@/shared/peer-address.js';
import type { AuthenticatedWebSocketRequest } from '@/shared/types.js';

type UpgradeVerifier = Parameters<typeof verifyWebSocketClient>[1];
type GatewayDependencies = {
  verifyClient: UpgradeVerifier;
  chat: Parameters<typeof handleChatConnection>[2]; shell: Parameters<typeof handleShellConnection>[1];
  /** Live speech bridge; absent builds simply have no streaming voice route. */
  voice?: { handleStream: (socket: WebSocket, request: AuthenticatedWebSocketRequest) => void };
};


/**
 * The pathname of an upgrade target, or `null` when the target is not a URL.
 * `new URL` throws on targets such as `//[`, and a throw inside `verifyClient`
 * leaves the handshake unanswered instead of aborting it: the client would wait
 * forever for a response that a malformed target must never earn. Callers treat
 * `null` as a target that is not one of their routes.
 */
function upgradePath(raw: string | undefined): string | null {
  try {
    return new URL(raw ?? '/', 'http://localhost').pathname;
  } catch {
    return null;
  }
}

function connectionPath(request: AuthenticatedWebSocketRequest): string {
  return upgradePath(request.url) ?? '';
}

/** The Android app's phone control route. */
const PHONE_PATH = '/phone';
/** The companion's WebSocket route. */
const REMOTE_COMPUTER_PATH = '/remote';

export function isRemoteComputerPath(path: string | null): boolean {
  return path === REMOTE_COMPUTER_PATH;
}

/**
 * Whether a remote-computer upgrade arrived over an actually-encrypted
 * transport, either directly or through a reverse proxy that terminates TLS.
 *
 * `x-forwarded-proto` is attacker-controllable on any request that reaches
 * this process directly (this is a raw Node upgrade handler, not an Express
 * `req`; `trust proxy` does not gate it), so it counts only when the peer that
 * sent it is loopback or explicitly configured in TRUSTED_PROXIES. A private
 * LAN address alone does not identify a TLS terminator.
 *
 * Plaintext is a development affordance only, and only for a client on this
 * machine: the peer socket decides it. The `Host` header cannot, because it is
 * whatever the caller typed - `Host: localhost` from a remote client used to
 * pass this check in any process that was not in production.
 */
export function isEncryptedRemoteCuaUpgrade(
  info: {
    req: {
      headers: Record<string, string | string[] | undefined>;
      socket: { encrypted?: boolean; remoteAddress?: string };
    };
  },
  env: { nodeEnv?: string; trustedProxies?: string } = {
    nodeEnv: process.env.NODE_ENV,
    trustedProxies: process.env.TRUSTED_PROXIES ?? process.env.GAJAE_TRUSTED_PROXIES,
  },
): boolean {
  const peer = stripMappedV4(String(info.req.socket.remoteAddress ?? '').trim());
  const forwardedHttps = isTrustedProxy(peer, { TRUSTED_PROXIES: env.trustedProxies })
    && String(info.req.headers['x-forwarded-proto'] ?? '').split(',', 1)[0].trim() === 'https';
  const plaintextDevelopment = isLoopbackAddress(peer) && env.nodeEnv !== 'production';
  return Boolean(info.req.socket.encrypted) || forwardedHttps || plaintextDevelopment;
}

export function createWebSocketServer(server: HttpServer, dependencies: GatewayDependencies): WebSocketServer {
  const verification = {
    // The companion has no API key. It authenticates its device credential in
    // the first protocol frame; this exception is deliberately path-scoped.
    verifyClient: (info: Parameters<VerifyClientCallbackSync<AuthenticatedWebSocketRequest>>[0]) => {
      const path = upgradePath(info.req.url);
      if (!isRemoteComputerPath(path)) return verifyWebSocketClient(info, dependencies.verifyClient);
      const encrypted = isEncryptedRemoteCuaUpgrade(info as never);
      if (!encrypted) {
        // Do not log headers containing credentials or tokens. The peer is
        // enough for the operator to identify the TLS-terminating proxy.
        console.warn('[WARN] Remote companion upgrade rejected: TLS or trusted HTTPS proxy required; peer:', info.req.socket.remoteAddress);
      }
      return encrypted;
    },
  };
  const gateway = new WebSocketServer({ ...verification, server });

  gateway.on('connection', (socket, rawRequest) => {
    const request = rawRequest as AuthenticatedWebSocketRequest;
    const pathname = connectionPath(request);
    // The companion has its own device credential lifecycle. Browser sockets
    // recheck the same gate as the handshake (including LAN / NO_AUTH).
    // Every ping wakes the phone's radio, and the phone already sends its own.
    startHeartbeat(socket, pathname === PHONE_PATH ? 120_000 : 30_000, isRemoteComputerPath(pathname) ? undefined : () => {
      try { return hasLiveWebSocketCredential(request, dependencies.verifyClient); }
      catch { return false; }
    });
    const handleRemoteComputer = () => {
      automationService.remoteComputerHub.handle(socket);
      return true;
    };
    const routeHandlers: Record<string, () => boolean> = {
      '/shell': () => {
        handleShellConnection(socket, dependencies.shell);
        return true;
      },
      '/ws': () => {
        handleChatConnection(socket, request, dependencies.chat);
        return true;
      },
      '/desktop-notifications': () => {
        handleDesktopNotificationsConnection(socket, request);
        return true;
      },
      // The Android app's own socket, behind the same sign-in as the page.
      [PHONE_PATH]: () => {
        handlePhoneConnection(socket, request.url);
        return true;
      },
      '/api/voice/stream': () => {
        if (!dependencies.voice) return false;
        dependencies.voice.handleStream(socket, request);
        return true;
      },
      [REMOTE_COMPUTER_PATH]: handleRemoteComputer,
    };
    if (routeHandlers[pathname]?.()) return;

    console.log('[WARN] Unknown WebSocket path:', pathname);
    socket.close();
  });
  return gateway;
}
