import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createSkillsRegistry, parseRegistrySearch, registrySkillId } from './skills-registry.service.js';
import { installSkillSnapshot } from './skills.service.js';

const markdown = '---\nname: review\ndescription: Review code\n---\nRead references/example.md.';

test('registry search normalizes results and coalesces repeated queries', async () => {
  let calls = 0;
  const registry = createSkillsRegistry((async (url: string) => {
    calls++;
    assert.equal(url, 'https://skills.sh/api/search?q=review&limit=30');
    return Response.json({ skills: [{ id: 'owner/repo/review', source: 'owner/repo', name: 'Review', installs: 42 }] });
  }) as typeof fetch);
  const results = await Promise.all([registry.search('Review'), registry.search('review')]);
  assert.equal(calls, 1);
  assert.deepEqual(results[0], [{ id: 'owner/repo/review', source: 'owner/repo', slug: 'review', name: 'Review', installs: 42 }]);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(parseRegistrySearch({ skills: [{ id: '../bad/review', source: '../bad', name: 'Bad' }] }), []);
  assert.throws(() => registrySkillId('https://example.com/review'), /GitHub skill/);
});

test('registry installs a complete package in the requested scope and refuses overwrites', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'registry-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createSkillsRegistry((async (url: string) => {
    assert.equal(url, 'https://skills.sh/api/download/owner/repo/review');
    return Response.json({ files: [{ path: 'SKILL.md', contents: markdown }, { path: 'references/example.md', contents: 'example' }] });
  }) as typeof fetch);
  const target = { scope: 'project' as const, projectPath: root };
  const installed = await registry.install('owner/repo/review', target);
  assert.equal(installed.name, 'review');
  assert.equal(installed.scope, 'project');
  assert.equal(await readFile(join(root, '.gjc/skills/review/references/example.md'), 'utf8'), 'example');
  await assert.rejects(registry.install('owner/repo/review', target), /already exists/);
  await assert.rejects(installSkillSnapshot([{ path: 'SKILL.md', contents: markdown }, { path: '../escape', contents: 'bad' }], target), /Unsafe/);
  await assert.rejects(installSkillSnapshot([{ path: 'SKILL.md', contents: markdown }, { path: 'C:\\escape', contents: 'bad' }], target), /Unsafe/);
});
