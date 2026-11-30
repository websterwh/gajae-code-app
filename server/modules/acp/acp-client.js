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
  #version = 1;
  #requestedVersion;
  #mcpServers;
  #negotiatedInfo;
  #terminalAuth;
  #turns = new Map();
  #cancelling = new Set();
  #onUpdate;
  #onPermission;
  #timeout;
  #closeTimer;

  constructor({ command, args = [], cwd, env = process.env, onUpdate = () => {}, onPermission, timeoutMs = 30_000, protocolVersion = 1, mcpServers = [], terminalAuth = false }) {
    if (typeof command !== 'string' || !command || !Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
      throw new TypeError('ACP requires an executable and an array of arguments');
    }
    this.#onUpdate = onUpdate;
    this.#onPermission = onPermission;
    this.#timeout = timeoutMs;
    this.#requestedVersion = protocolVersion === 2 ? 2 : 1;
    this.#mcpServers = mcpServers;
    this.#terminalAuth = terminalAuth;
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
    for (const turn of this.#turns.values()) turn.reject(error);
    this.#turns.clear();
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
        if (this.#version === 2 && message.params?.update?.sessionUpdate === 'state_update' && message.params.update.state === 'idle') {
          this.#turns.get(message.params.sessionId)?.resolve({ stopReason: message.params.update.stopReason ?? null, error: message.params.update.error });
        }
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
      const info = await this.#request('initialize', this.#requestedVersion === 2
        ? { protocolVersion: 2, capabilities: this.#terminalAuth ? { auth: { terminal: {} } } : {}, info: { name: 'gajae-app', version: '2.0.0' } }
        : { protocolVersion: 1, clientCapabilities: this.#terminalAuth ? { auth: { terminal: true } } : {} });
      if (![1, this.#requestedVersion].includes(info?.protocolVersion)) throw new Error('Unsupported ACP protocol version');
      this.#version = info.protocolVersion;
      this.#negotiatedInfo = info;
      if (this.#version === 2 && !info.capabilities?.session) throw new Error('Agent does not support ACP sessions');
      this.#initialized = true;
      return this.#version === 2 ? {
        ...info,
        agentCapabilities: { loadSession: true },
        authMethods: (info.authMethods ?? []).filter((method) => method.type === 'agent' || (this.#terminalAuth && method.type === 'terminal')).map((method) => ({ ...method, id: method.methodId })),
      } : info;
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
    return this.#request(this.#version === 2 ? 'auth/login' : 'authenticate', { methodId }, 0);
  }

  #sessionMcp() {
    return this.#mcpServers.map((server) => {
      if (this.#version === 2) {
        if (!this.#negotiatedInfo.capabilities?.session?.mcp?.stdio) throw new Error('Agent does not support stdio MCP servers');
        return { ...server, type: 'stdio' };
      }
      const { type: _type, ...v1 } = server;
      return v1;
    });
  }

  loadSession(sessionId, cwd) {
    this.#requireInitialized();
    return this.#request(this.#version === 2 ? 'session/resume' : 'session/load', { sessionId, cwd, mcpServers: this.#sessionMcp(), ...(this.#version === 2 ? { replayFrom: { type: 'start' } } : {}) });
  }

  setModel(sessionId, modelId) {
    this.#requireInitialized();
    return this.#request('session/set_model', { sessionId, modelId });
  }

  setConfigOption(sessionId, configId, value) {
    this.#requireInitialized();
    return this.#request('session/set_config_option', { sessionId, configId, value, ...(this.#version === 2 ? { type: 'select' } : {}) });
  }

  async newSession(cwd) {
    this.#requireInitialized();
    const result = await this.#request('session/new', { cwd, mcpServers: this.#sessionMcp() });
    if (typeof result?.sessionId !== 'string' || !result.sessionId) throw new Error('ACP agent returned no session ID');
    return result;
  }

  async prompt(sessionId, text) {
    this.#requireInitialized();
    if (this.#active.has(sessionId)) throw new Error('ACP session already has a pending prompt');
    this.#active.add(sessionId);
    try {
      // Prompt turns can legitimately take longer than the handshake timeout.
      const params = { sessionId, prompt: [{ type: 'text', text }] };
      if (this.#version === 1) return await this.#request('session/prompt', params, 0);
      const completion = new Promise((resolve, reject) => this.#turns.set(sessionId, { resolve, reject }));
      // Attach a rejection handler immediately in case the process exits before acceptance.
      const accepted = this.#request('session/prompt', params, 0);
      const [, result] = await Promise.all([accepted, completion]);
      return result;
    } finally {
      this.#turns.delete(sessionId);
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
