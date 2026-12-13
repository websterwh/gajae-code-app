import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import {
  GJC_JOB_PROJECTION_PROTOCOL_VERSION,
  isJobProjectionInboundFrame,
  isJobProjectionOutboundFrame,
  type JobProjectionErrorCode,
  type JobProjectionEvent,
  type JobProjectionInboundFrame,
  type JobSnapshot,
} from '../../shared/gjc-job-projection-protocol';
import { useAuth } from '../components/auth/context/AuthContext';
import { api } from '../utils/api';
import { useResumeSignal } from '../hooks/useResumeSignal';

export type ServerEvent = { kind?: string; type?: string; sessionId?: string; seq?: number; replayGeneration?: string | null; [key: string]: unknown };
type JobSubscription = {
  jobId: string;
  getCursor: () => number;
  onSubscribed: (snapshot: JobSnapshot) => void;
  applyReplayChunk: (events: JobProjectionEvent[]) => boolean;
  applyLiveEvent: (event: JobProjectionEvent) => boolean;
  onError: (code: JobProjectionErrorCode | 'protocol_violation') => void;
};
type JobIntent = JobSubscription & { owners: number; subscriptionId: string | null; watermark: number | null; generation: number };
type ServerEventListener = (event: ServerEvent) => void;
type WebSocketContextType = {
  ws: WebSocket | null;
  sendMessage: (message: unknown) => boolean;
  subscribe: (listener: ServerEventListener) => () => void;
  registerJobSubscription: (subscription: JobSubscription) => () => void;
  latestMessage: ServerEvent | null;
  isConnected: boolean;
  isServerDraining: boolean;
};

const WebSocketContext = createContext<WebSocketContextType | null>(null);

export const useWebSocket = () => {
  const connection = useContext(WebSocketContext);
  if (!connection) throw new Error('useWebSocket must be used within a WebSocketProvider');
  return connection;
};

export const isServerDrainingCloseEvent = (event: Pick<CloseEvent, 'code' | 'reason'>) => event.code === 1001 && event.reason === 'server-draining';

export const ServerDrainingOverlay = ({ isServerDraining }: { isServerDraining: boolean }) => {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const reloadMenuRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isServerDraining) overlayRef.current?.focus();
    else setMenu(null);
  }, [isServerDraining]);
  useEffect(() => {
    if (menu) reloadMenuRef.current?.focus();
    else if (isServerDraining) overlayRef.current?.focus();
  }, [isServerDraining, menu]);
  if (!isServerDraining) return null;
  return (
    <div
      ref={overlayRef}
      role="alertdialog"
      tabIndex={-1}
      aria-modal="true"
      aria-labelledby="server-draining-title"
      aria-describedby="server-draining-description"
      aria-live="assertive"
      onContextMenu={event => { event.preventDefault(); setMenu({ x: Math.max(0, Math.min(event.clientX, window.innerWidth - 160)), y: Math.max(0, Math.min(event.clientY, window.innerHeight - 48)) }); }}
      onClick={() => setMenu(null)}
      onKeyDown={event => { if (event.key === "Escape") setMenu(null); }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2147483647,
        display: 'grid',
        placeItems: 'center',
        padding: '1.5rem',
        background: 'rgba(0, 0, 0, 0.72)',
      }}
    >
      <section
        style={{
          maxWidth: '32rem',
          padding: '2rem',
          borderRadius: '0.75rem',
          background: 'var(--background, #fff)',
          color: 'var(--foreground, #111)',
          boxShadow: '0 1rem 3rem rgba(0, 0, 0, 0.35)',
        }}
      >
        <h1 id="server-draining-title">Server is shutting down</h1>
        <p id="server-draining-description">
          The server is cleaning up active work. Your job state is preserved and will be available when the server returns. Reconnecting automatically…
        </p>
        <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-md border border-border px-3 py-2 text-sm">Reload now</button>
      </section>
      {menu && <div role="menu" className="fixed rounded-md border border-border bg-background p-1 shadow-lg" style={{ left: menu.x, top: menu.y }}><button ref={reloadMenuRef} role="menuitem" type="button" className="w-36 rounded px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => window.location.reload()}>Reload</button></div>}
    </div>
  );
};

const websocketAddress = () => `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
const jobFrame = (type: JobProjectionInboundFrame['type'], jobId: string, extras: Record<string, unknown>) => ({ protocolVersion: GJC_JOB_PROJECTION_PROTOCOL_VERSION, type, jobId, ...extras }) as JobProjectionInboundFrame;

const useWebSocketConnection = (): WebSocketContextType => {
  const currentSocket = useRef<WebSocket | null>(null);
  const generation = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isUnmounted = useRef(false);
  const previouslyOpened = useRef(false);
  const eventListeners = useRef(new Set<ServerEventListener>());
  const subscriptions = useRef(new Map<string, JobIntent>());
  const { user } = useAuth();
  const lastUser = useRef(user);
  const draining = useRef(false);
  const retryAttempt = useRef(0);
  // Keep probes serialized across socket generations. A boolean lets an old
  // request's finally block clear the flag while a newer identity check is
  // still running, which can start overlapping authenticated reconnects.
  const checkingIdentity = useRef<object | null>(null);
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [latestMessage, setLatestMessage] = useState<ServerEvent | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [isServerDraining, setIsServerDraining] = useState(false);

  const publish = useCallback((message: ServerEvent) => {
    eventListeners.current.forEach((listener) => {
      try {
        listener(message);
      } catch (error) {
        console.error('WebSocket listener error:', error);
      }
    });
    setLatestMessage(message);
  }, []);

  const cancelReconnect = useCallback(() => {
    if (reconnectTimer.current !== null) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
  }, []);

  const sendFrame = useCallback((frame: JobProjectionInboundFrame) => {
    if (!isJobProjectionInboundFrame(frame)) return;
    const socket = currentSocket.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  }, []);

  const subscribeJobs = useCallback((socketGeneration: number) => {
    subscriptions.current.forEach((intent) => {
      intent.generation = socketGeneration;
      intent.subscriptionId = null;
      intent.watermark = null;
      sendFrame(jobFrame('gjc.job.subscribe', intent.jobId, { after: intent.getCursor() }));
    });
  }, [sendFrame]);

  const processJobFrame = useCallback((message: unknown, socketGeneration: number) => {
    if (!isJobProjectionOutboundFrame(message)) return;
    const intent = typeof message.jobId === 'string' ? subscriptions.current.get(message.jobId) : undefined;
    if (!intent || intent.generation !== socketGeneration) return;

    if (message.kind === 'gjc_job_subscribed' && intent.subscriptionId === null) {
      intent.subscriptionId = message.subscriptionId;
      intent.watermark = message.watermark;
      intent.onSubscribed(message.snapshot);
      sendFrame(jobFrame('gjc.job.replay', intent.jobId, { subscriptionId: message.subscriptionId, after: intent.getCursor() }));
      return;
    }
    // A failure reaches its subscriber even when the subscription was never
    // confirmed: a rejected subscribe has no subscription id, and dropping it
    // leaves the panel spinning with nothing to explain why.
    if (message.kind === 'gjc_job_error') {
      if (message.subscriptionId === undefined || intent.subscriptionId === null || intent.subscriptionId === message.subscriptionId) intent.onError(message.code);
      return;
    }
    if (intent.subscriptionId !== message.subscriptionId) return;
    if (message.kind === 'gjc_job_replay_chunk') {
      if (intent.watermark !== message.watermark) {
        intent.onError('protocol_violation');
      } else if (intent.applyReplayChunk(message.events) && !message.done && message.nextCursor !== null) {
        sendFrame(jobFrame('gjc.job.replay', intent.jobId, { subscriptionId: message.subscriptionId, after: message.nextCursor }));
      }
    } else if (message.kind === 'gjc_job_event') {
      intent.applyLiveEvent(message.event);
    }
  }, [sendFrame]);

  const connect = useCallback((socketGeneration: number, authenticated: boolean) => {
    if (isUnmounted.current || generation.current !== socketGeneration || !authenticated) return;
    const scheduleRetry = () => {
      cancelReconnect();
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(retryAttempt.current++, 5));
      reconnectTimer.current = setTimeout(async () => {
        reconnectTimer.current = null;
        if (isUnmounted.current || generation.current !== socketGeneration) return;
        if (checkingIdentity.current !== null) {
          scheduleRetry();
          return;
        }
        const probe = { generation: socketGeneration };
        checkingIdentity.current = probe;
        try {
          const response = await api.auth.user({ cache: 'no-store' });
          if (isUnmounted.current || generation.current !== socketGeneration) return;
          if (response.status === 401 || response.status === 403) {
            window.location.reload();
            return;
          }
          if (!response.ok) { scheduleRetry(); return; }
          const payload = await response.json();
          if (isUnmounted.current || generation.current !== socketGeneration) return;
          const expected = lastUser.current;
          if (!payload.user || (payload.user.id ?? payload.user.username) !== (expected?.id ?? expected?.username)) {
            window.location.reload();
            return;
          }
          connect(socketGeneration, authenticated);
        } catch {
          if (!isUnmounted.current && generation.current === socketGeneration) scheduleRetry();
        } finally {
          // A stale probe must never clear a newer generation's lock.
          if (checkingIdentity.current === probe) checkingIdentity.current = null;
        }
      }, delay);
    };
    try {
      const socket = new WebSocket(websocketAddress());
      currentSocket.current = socket;
      setWs(socket);
      const ownsSocket = () => !isUnmounted.current && generation.current === socketGeneration && currentSocket.current === socket;

      socket.onopen = () => {
        if (!ownsSocket()) return;
        retryAttempt.current = 0;
        draining.current = false;
        setIsServerDraining(false);
        window.dispatchEvent(new Event('gaja-server-reconnected'));
        setIsConnected(true);
        if (previouslyOpened.current) publish({ kind: 'websocket_reconnected', timestamp: Date.now() });
        previouslyOpened.current = true;
        subscribeJobs(socketGeneration);
      };
      socket.onmessage = (event) => {
        if (!ownsSocket()) return;
        try {
          const message: unknown = JSON.parse(event.data);
          processJobFrame(message, socketGeneration);
          publish(message as ServerEvent);
        } catch (error) {
          console.error('Error parsing WebSocket message:', error);
        }
      };
      socket.onclose = (event) => {
        if (!ownsSocket()) return;
        setIsConnected(false);
        currentSocket.current = null;
        setWs(null);
        cancelReconnect();
        if (isServerDrainingCloseEvent(event)) {
          draining.current = true;
          setIsServerDraining(true);
          window.dispatchEvent(new Event('gaja-server-draining'));
        }
        scheduleRetry();
      };
      socket.onerror = (event) => {
        if (ownsSocket()) console.error('WebSocket error:', event);
      };
    } catch (error) {
      if (generation.current === socketGeneration && !isUnmounted.current) {
        console.error('Error creating WebSocket connection:', error);
        scheduleRetry();
      }
    }
  }, [cancelReconnect, processJobFrame, publish, subscribeJobs]);

  useEffect(() => {
    const oldIdentity = lastUser.current?.id ?? lastUser.current?.username ?? null;
    const newIdentity = user?.id ?? user?.username ?? null;
    if (lastUser.current !== user) {
      subscriptions.current.clear();
      lastUser.current = user;
    }
    if (newIdentity !== null && newIdentity !== oldIdentity) {
      draining.current = false;
      setIsServerDraining(false);
    }
  }, [user]);

  useEffect(() => {
    isUnmounted.current = false;
    const socketGeneration = generation.current + 1;
    generation.current = socketGeneration;
    cancelReconnect();
    const oldSocket = currentSocket.current;
    currentSocket.current = null;
    setWs(null);
    setIsConnected(false);
    oldSocket?.close();
    retryAttempt.current = 0;
    connect(socketGeneration, Boolean(user));

    return () => {
      if (generation.current !== socketGeneration) return;
      generation.current += 1;
      cancelReconnect();
      const socket = currentSocket.current;
      currentSocket.current = null;
      setWs(null);
      setIsConnected(false);
      socket?.close();
    };
  }, [cancelReconnect, connect, user]);

  // A suspended page can keep a socket object after the connection underneath
  // it is gone, and no `close` event is guaranteed on wake. Without this, the
  // UI stayed "connected" while nothing was arriving: a run that finished
  // during the sleep never delivered its terminal event, and the row sat on a
  // timer that had been counting wall-clock hours.
  useResumeSignal(() => {
    if (isUnmounted.current || draining.current || !user || reconnectTimer.current !== null || checkingIdentity.current !== null) return;
    const socket = currentSocket.current;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
    cancelReconnect();
    if (socket) {
      currentSocket.current = null;
      try { socket.close(); } catch { /* already gone */ }
    }
    connect(generation.current, true);
  });

  useEffect(() => () => {
    isUnmounted.current = true;
  }, []);

  const sendMessage = useCallback((message: unknown) => {
    const socket = currentSocket.current;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch (error) {
      console.error('WebSocket send failed:', error);
      return false;
    }
  }, []);

  const subscribe = useCallback((listener: ServerEventListener) => {
    eventListeners.current.add(listener);
    return () => eventListeners.current.delete(listener);
  }, []);

  const registerJobSubscription = useCallback((subscription: JobSubscription) => {
    const prior = subscriptions.current.get(subscription.jobId);
    if (prior) {
      prior.owners += 1;
      Object.assign(prior, subscription);
    } else {
      subscriptions.current.set(subscription.jobId, { ...subscription, owners: 1, subscriptionId: null, watermark: null, generation: generation.current });
    }
    const intent = subscriptions.current.get(subscription.jobId)!;
    if (currentSocket.current?.readyState === WebSocket.OPEN) {
      intent.subscriptionId = null;
      intent.watermark = null;
      sendFrame(jobFrame('gjc.job.subscribe', intent.jobId, { after: intent.getCursor() }));
    }
    return () => {
      const active = subscriptions.current.get(subscription.jobId);
      if (!active) return;
      active.owners -= 1;
      if (active.owners !== 0) return;
      if (active.subscriptionId) sendFrame(jobFrame('gjc.job.unsubscribe', active.jobId, { subscriptionId: active.subscriptionId }));
      subscriptions.current.delete(subscription.jobId);
    };
  }, [sendFrame]);

  return useMemo(() => ({ ws, sendMessage, subscribe, registerJobSubscription, latestMessage, isConnected, isServerDraining }), [isConnected, isServerDraining, latestMessage, registerJobSubscription, sendMessage, subscribe, ws]);
};

export const WebSocketProvider = ({ children }: { children: React.ReactNode }) => {
  const value = useWebSocketConnection();
  return (
    <WebSocketContext.Provider value={value}>
      {children}
      <ServerDrainingOverlay isServerDraining={value.isServerDraining} />
    </WebSocketContext.Provider>
  );
};
