import { stripVTControlCharacters } from 'node:util';

import { childEnvironment } from '../../shared/child-environment.js';

const MAX_OUTPUT = 128 * 1024;
const TIMEOUT = 10 * 60_000;
const SAFE_ENV = /^(?:[A-Z][A-Z0-9_]{0,127})$/;
const BLOCK_ENV = /^(?:PATH|HOME|USERPROFILE|SHELL|COMSPEC|PATHEXT|ENV|BASH_ENV|NODE_OPTIONS|NODE_PATH|PYTHON.*|LD_.*|DYLD_.*|.*PROXY.*|.*CERT.*|.*TOKEN.*|.*SECRET.*|.*PASSWORD.*|.*KEY.*|GJC_DESKTOP.*|API_KEY)$/i;

export function terminalLaunch(agent, method) {
  if (method?.type !== 'terminal') throw new Error('Not a terminal authentication method');
  const args = method.args ?? [];
  if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== 'string' || arg.length > 4096)) throw new Error('Invalid terminal login arguments');
  const extra = Array.isArray(method.env) ? method.env.map(({ name, value }) => [name, value]) : Object.entries(method.env ?? {});
  const env = childEnvironment();
  for (const [name, value] of extra) {
    if (typeof name !== 'string' || !SAFE_ENV.test(name) || BLOCK_ENV.test(name) || typeof value !== 'string' || value.length > 4096) throw new Error('Unsafe terminal login environment override');
    env[name] = value;
  }
  if (/(?:^|[\\/])(?:sh|bash|zsh|fish|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh|ssh)$/i.test(agent.command) || /\.(?:bat|cmd)$/i.test(agent.command)) throw new Error('Shell launch targets cannot use terminal login');
  return { command: agent.command, args: [...agent.args, ...args], env };
}

export async function createTerminalLogin(agent, method, cwd, spawnPty) {
  const launch = terminalLaunch(agent, method);
  const spawn = spawnPty ?? (await import('node-pty')).default.spawn;
  const pty = spawn(launch.command, launch.args, { cwd, env: launch.env, name: 'xterm-256color', cols: 100, rows: 30 });
  let output = '';
  let done = false;
  let resolve;
  const completed = new Promise((finish) => { resolve = finish; });
  const timer = setTimeout(() => stop(), TIMEOUT);
  timer.unref();
  function finish(code) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    resolve(code);
  }
  function stop() {
    if (done) return;
    try { pty.kill(); } finally { finish(null); }
  }
  pty.onData((data) => { if (!done) output = (output + data).slice(-MAX_OUTPUT); });
  pty.onExit(({ exitCode, signal }) => finish(signal ? null : exitCode));
  return {
    completed,
    stop,
    read: () => ({ output: stripVTControlCharacters(output), done }),
    write(text) {
      if (done || typeof text !== 'string' || text.length > 8192) throw new Error('Invalid or closed terminal input');
      pty.write(text);
    },
  };
}
