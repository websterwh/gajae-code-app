import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

const MAX_FRAME = 8 * 1024 * 1024;

/**
 * ACP v1, newline-delimited JSON-RPC over a trusted, locally installed agent.
 * No shell interpolation, no implicit client filesystem or terminal access.
 * The caller owns permission UI, session persistence and agent installation.
 */
export class AcpClient {
  #child;
  #decoder = new StringDecoder('utf8');
  #buffer = '';
  #pending = new Map();
  #nextId = 1;
  #closed = false;
  #initialized = false;
  #initializing = false;
  #active = new Set();
  #cancelling = new Set();
  #onUpdate;
  #onPermission;
  #timeout;
  #closeTimer;

  constructor({ command, args = [], cwd, env = process.env, onUpdate = () => {}, onPermission, timeoutMs = 30_000 }) {
    if (typeof command !== 'string' || !command || !Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      throw new TypeError('ACP requires an executable and an array of arguments');
    }
    this.#onUpdate = onUpdate;
    this.#onPermission = onPermission;
    this.#timeout = timeoutMs;
    this.#child = spawn(command, args, { cwd, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#child.stderr.resume(); // Never mix logs or possible credentials into protocol events.
    this.#child.stdout.on('data', (chunk) => this.#receive(chunk));
    this.#child.stdout.on('error', (error) => this.#fail(error));
    this.#child.stdin.on('error', (error) => this.#fail(error));
    this.#child.on('error', (error) => this.#fail(error));
    this.#child.on('close', (code, signal) => {
      clearTimeout(this.#closeTimer);
      this.#fail(new Error('ACP agent exited: ' + (signal ?? code)));
    });
  }

  #fail(error) {
    if (this.#closed) return;
    this.#closed = true;
    for (const entry of this.#pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.#pending.clear();
    this.#child.stdin.destroy();
    this.#child.kill();
    this.#closeTimer = setTimeout(() => this.#child.kill('SIGKILL'), 2000);
    this.#closeTimer.unref();
  }

  close() {
    this.#fail(new Error('ACP connection closed'));
  }

  #send(message) {
    if (this.#closed) throw new Error('ACP connection closed');
    const frame = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n';
    if (Buffer.byteLength(frame) > MAX_FRAME) throw new Error('ACP frame too large');
    this.#child.stdin.write(frame);
  }

  #request(method, params, timeout = this.#timeout) {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      const timer = timeout > 0 ? setTimeout(() => {
        this.#fail(new Error('ACP request timed out: ' + method));
      }, timeout) : undefined;
      timer?.unref();
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  #receive(chunk) {
    if (this.#closed) return;
    this.#buffer += this.#decoder.write(chunk);
    let newline;
    while ((newline = this.#buffer.indexOf('\n')) !== -1) {
      const line = this.#buffer.slice(0, newline);
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line.trim()) continue;
      try {
        if (Buffer.byteLength(line) > MAX_FRAME) throw new Error('ACP frame too large');
        const message = JSON.parse(line);
        if (!message || message.jsonrpc !== '2.0' || Array.isArray(message)) throw new Error('Invalid ACP envelope');
        this.#dispatch(message);
      } catch {
        this.#fail(new Error('Invalid ACP protocol output'));
        return;
      }
    }
    if (Buffer.byteLength(this.#buffer) > MAX_FRAME) this.#fail(new Error('ACP frame too large'));
  }

  #dispatch(message) {
    if (typeof message.method === 'string') {
      if (Object.hasOwn(message, 'id')) {
        void this.#handleAgentRequest(message);
      } else if (message.method === 'session/update') {
        this.#onUpdate(message.params);
      }
      return;
    }
    const entry = this.#pending.get(message.id);
    if (!entry) return;
    if (Object.hasOwn(message, 'result') === Object.hasOwn(message, 'error')) {
      throw new Error('Invalid ACP response');
    }
    this.#pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      const error = new Error(message.error.message ?? 'ACP request failed');
      error.code = message.error.code;
      entry.reject(error);
    } else {
      entry.resolve(message.result);
    }
  }

  async #handleAgentRequest({ id, method, params }) {
    let response;
    try {
      if (method !== 'session/request_permission') {
        response = { error: { code: -32601, message: 'Unsupported client method' } };
      } else {
        // No UI or invalid option means cancellation, never automatic approval.
        const optionId = this.#active.has(params?.sessionId) && this.#onPermission
          ? await this.#onPermission(params)
          : undefined;
        const selected = typeof optionId === 'string' && Array.isArray(params?.options)
          && params.options.some((option) => option.optionId === optionId)
          && this.#active.has(params.sessionId) && !this.#cancelling.has(params.sessionId);
        response = { result: { outcome: selected
          ? { outcome: 'selected', optionId }
          : { outcome: 'cancelled' } } };
      }
    } catch {
      response = { result: { outcome: { outcome: 'cancelled' } } };
    }
    try {
      this.#send({ id, ...response });
    } catch {
      // The process may have exited while waiting for a permission response.
    }
  }

  async initialize() {
    if (this.#initializing || this.#initialized) throw new Error('ACP already initializing or initialized');
    this.#initializing = true;
    try {
      const info = await this.#request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      if (info?.protocolVersion !== 1) throw new Error('Unsupported ACP protocol version');
      this.#initialized = true;
      return info;
    } catch (error) {
      this.#fail(error);
      throw error;
    } finally {
      this.#initializing = false;
    }
  }

  #requireInitialized() {
    if (!this.#initialized || this.#closed) throw new Error('ACP connection not initialized or closed');
  }

  authenticate(methodId) {
    this.#requireInitialized();
    return this.#request('authenticate', { methodId }, 0);
  }

  loadSession(sessionId, cwd) {
    this.#requireInitialized();
    return this.#request('session/load', { sessionId, cwd, mcpServers: [] });
  }

  setModel(sessionId, modelId) {
    this.#requireInitialized();
    return this.#request('session/set_model', { sessionId, modelId });
  }

  setConfigOption(sessionId, configId, value) {
    this.#requireInitialized();
    return this.#request('session/set_config_option', { sessionId, configId, value });
  }

  async newSession(cwd) {
    this.#requireInitialized();
    const result = await this.#request('session/new', { cwd, mcpServers: [] });
    if (typeof result?.sessionId !== 'string' || !result.sessionId) throw new Error('ACP agent returned no session ID');
    return result;
  }

  async prompt(sessionId, text) {
    this.#requireInitialized();
    if (this.#active.has(sessionId)) throw new Error('ACP session already has a pending prompt');
    this.#active.add(sessionId);
    try {
      // Prompt turns can legitimately take longer than the handshake timeout.
      return await this.#request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, 0);
    } finally {
      this.#active.delete(sessionId);
      this.#cancelling.delete(sessionId);
    }
  }

  cancel(sessionId) {
    this.#requireInitialized();
    if (this.#active.has(sessionId)) {
      this.#cancelling.add(sessionId);
      this.#send({ method: 'session/cancel', params: { sessionId } });
    }
  }
}
