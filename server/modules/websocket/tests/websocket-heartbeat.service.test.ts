import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type { WebSocket } from 'ws';

import { startHeartbeat } from '@/modules/websocket/services/websocket-heartbeat.service.js';

class Socket extends EventEmitter {
  readonly OPEN = 1;
  readyState = this.OPEN;
  pings = 0;
  terminations = 0;
  ping() { this.pings++; }
  terminate() {
    this.terminations++;
    this.readyState = 3;
    this.emit('close');
  }
}

test('a silent peer is terminated after a missed heartbeat', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const socket = new Socket();
  startHeartbeat(socket as unknown as WebSocket, 30_000);
  t.mock.timers.tick(30_000);
  assert.equal(socket.pings, 1);
  assert.equal(socket.terminations, 0);
  t.mock.timers.tick(30_000);
  assert.equal(socket.terminations, 1);
  t.mock.timers.tick(60_000);
  assert.equal(socket.terminations, 1);
  assert.equal(socket.listenerCount('pong'), 0);
});

test('a responding peer remains connected and close cancels the heartbeat', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const socket = new Socket();
  startHeartbeat(socket as unknown as WebSocket, 30_000);
  t.mock.timers.tick(30_000);
  socket.emit('pong');
  t.mock.timers.tick(30_000);
  assert.equal(socket.pings, 2);
  assert.equal(socket.terminations, 0);
  socket.emit('close');
  t.mock.timers.tick(60_000);
  assert.equal(socket.pings, 2);
  assert.equal(socket.terminations, 0);
});
