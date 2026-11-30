import type { WebSocket } from 'ws';

/** Release silent peers instead of retaining their sockets and listeners indefinitely. */
export function startHeartbeat(socket: WebSocket, intervalMs = 30_000, stillAuthorized?: () => boolean): void {
  let awaitingPong = false;
  const onPong = () => { awaitingPong = false; };
  const stop = () => {
    clearInterval(timer);
    socket.off('pong', onPong);
    socket.off('close', stop);
    socket.off('error', stop);
  };
  const timer = setInterval(() => {
    if (socket.readyState !== socket.OPEN) return;
    if (stillAuthorized && !stillAuthorized()) {
      socket.terminate();
      return;
    }
    if (awaitingPong) {
      socket.terminate();
      return;
    }
    awaitingPong = true;
    try { socket.ping(); } catch { socket.terminate(); }
  }, intervalMs);
  socket.on('pong', onPong);
  socket.on('close', stop);
  socket.on('error', stop);
}
