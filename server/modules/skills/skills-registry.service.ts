import { installSkillSnapshot, type SkillTarget } from './skills.service.js';

const ORIGIN = 'https://skills.sh';
const TTL = 60_000;
const MAX_SEARCHES = 64;
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export type RegistrySkill = { id: string; source: string; slug: string; name: string; installs: number };

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function registrySkillId(id: string): { source: string; slug: string } {
  const parts = id.split('/');
  const source = parts.slice(0, 2).join('/');
  const slug = parts[2] ?? '';
  if (parts.length !== 3 || !REPO.test(source) || !SLUG.test(slug) || id.includes('..')) throw new Error('Use a skills.sh GitHub skill (owner/repository/skill).');
  return { source, slug };
}

export function parseRegistrySearch(payload: unknown): RegistrySkill[] {
  const rows = object(payload)?.skills;
  if (!Array.isArray(rows)) throw new Error('Unexpected skills.sh search response.');
  const results: RegistrySkill[] = [];
  for (const row of rows) {
    const value = object(row);
    if (!value || typeof value.id !== 'string' || typeof value.name !== 'string') continue;
    try {
      const { source, slug } = registrySkillId(value.id);
      if (value.source !== source || results.some(result => result.id === value.id)) continue;
      results.push({ id: value.id, source, slug, name: value.name.slice(0, 160), installs: typeof value.installs === 'number' && Number.isFinite(value.installs) ? Math.max(0, value.installs) : 0 });
    } catch { /* Non-GitHub sources are not supported by this snapshot endpoint. */ }
    if (results.length >= 30) break;
  }
  return results;
}

async function registryJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, { signal: AbortSignal.timeout(15_000), redirect: 'error', headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(response.status === 404 ? 'No downloadable snapshot is available for this skill. Open its source page to install manually.' : `skills.sh returned HTTP ${response.status}. Try again later.`);
  if (!response.body || Number(response.headers.get('content-length') ?? 0) > MAX_RESPONSE_BYTES) throw new Error('Invalid or oversized skills.sh response.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('skills.sh response is too large.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

// The anonymous CLI endpoints are used by self-hosted deployments. The
// documented v1 API requires Vercel OIDC, which this app does not require.
export function createSkillsRegistry(fetcher: typeof fetch = fetch) {
  const cache = new Map<string, { expires: number; promise: Promise<RegistrySkill[]> }>();
  return {
    search(query: string): Promise<RegistrySkill[]> {
      const q = query.trim().toLowerCase();
      if (q.length < 2 || q.length > 120) throw new Error('Enter a search between 2 and 120 characters.');
      const cached = cache.get(q);
      if (cached && cached.expires > Date.now()) return cached.promise;
      const promise = registryJson(`${ORIGIN}/api/search?${new URLSearchParams({ q, limit: '30' })}`, fetcher).then(parseRegistrySearch)
        .catch((error: unknown) => { if (cache.get(q)?.promise === promise) cache.delete(q); throw error; });
      if (cache.size >= MAX_SEARCHES) { const oldest = cache.keys().next().value; if (oldest !== undefined) cache.delete(oldest); }
      cache.set(q, { expires: Date.now() + TTL, promise });
      return promise;
    },
    async install(id: string, target: SkillTarget, env: NodeJS.ProcessEnv = process.env) {
      const { source, slug } = registrySkillId(id);
      const payload = object(await registryJson(`${ORIGIN}/api/download/${source.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(slug)}`, fetcher));
      if (!Array.isArray(payload?.files)) throw new Error('No downloadable snapshot is available for this skill.');
      const files = payload.files.map((value: unknown) => {
        const file = object(value);
        if (!file || typeof file.path !== 'string' || typeof file.contents !== 'string') throw new Error('Invalid skill snapshot file.');
        return { path: file.path, contents: file.contents };
      });
      return installSkillSnapshot(files, target, env);
    },
  };
}
