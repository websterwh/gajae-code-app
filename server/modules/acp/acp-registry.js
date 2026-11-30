import { binaryChoice } from './acp-binary.js';

const URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const MAX_BYTES = 2 * 1024 * 1024;
// Exact versions only; no git URLs, local paths, tags, ranges or executable flags.
const NPM = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i;
const PYPI = /^[a-z0-9][a-z0-9._-]*==\d+\.\d+\.\d+(?:[a-z0-9.-]+)?$/i;

export function registryCatalog(data) {
  if (!Array.isArray(data?.agents)) throw new Error('Invalid ACP registry');
  return data.agents.filter((agent) => typeof agent?.id === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(agent.id)
    && typeof agent.name === 'string' && typeof agent.version === 'string').slice(0, 500).map((agent) => {
    const choices = [];
    for (const kind of ['npx', 'uvx']) {
      const entry = agent.distribution?.[kind];
      if (!entry || typeof entry.package !== 'string' || !(kind === 'npx' ? NPM : PYPI).test(entry.package)) continue;
      if (entry.env && Object.keys(entry.env).length) continue; // Operator can configure these manually.
      if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== 'string'))) continue;
      choices.push({ kind, package: entry.package, args: entry.args ?? [] });
    }
    const binary = binaryChoice(agent.distribution?.binary);
    if (binary) choices.push(binary);
    return { id: agent.id, name: agent.name, version: agent.version, description: String(agent.description ?? '').slice(0, 500), choices, binary: Boolean(agent.distribution?.binary) };
  });
}

export function createRegistry(fetcher = fetch) {
  let cache;
  let expires = 0;
  let flight;
  async function list() {
    if (cache && Date.now() < expires) return cache;
    if (flight) return flight;
    flight = (async () => {
      const response = await fetcher(URL, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!response.ok || !response.body) throw new Error('ACP registry unavailable');
      const reader = response.body.getReader();
      const chunks = [];
      let bytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BYTES) throw new Error('ACP registry too large');
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      cache = registryCatalog(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      expires = Date.now() + 5 * 60_000;
      return cache;
    })();
    try { return await flight; } finally { flight = null; }
  }
  return { list };
}

export function registryAgent(entry, kind) {
  const choice = entry.choices.find((item) => item.kind === kind);
  if (!choice) throw new Error('Unsupported registry distribution');
  return {
    id: entry.id, name: entry.name, version: entry.version, source: 'registry',
    command: kind,
    args: kind === 'npx' ? ['--yes', '--', choice.package, ...choice.args] : [choice.package, ...choice.args],
  };
}
