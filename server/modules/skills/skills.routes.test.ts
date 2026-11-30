import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import createSkillsRouter from './skills.routes.js';

test('production mounts the instantiated skills router', async () => {
  const source = await readFile(new URL('../../index.js', import.meta.url), 'utf8');
  assert.match(source, /app\.use\('\/api\/skills', authenticateToken, skillsRoutes\(\)\)/u);
});

test('skills API lists bundled skills and supports the custom skill lifecycle', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'skills-routes-'));
  const previous = process.env.GJC_WORKER_AGENT_DIR;
  process.env.GJC_WORKER_AGENT_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.GJC_WORKER_AGENT_DIR;
    else process.env.GJC_WORKER_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const app = express();
  app.use(express.json());
  app.use('/api/skills', createSkillsRouter());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/skills`;
  const list = await fetch(base);
  assert.equal(list.status, 200);
  const body = await list.json() as { data: { skills: unknown[]; bundledSkills: Array<{name: string}> } };
  assert.deepEqual(body.data.skills, []);
  assert.ok(body.data.bundledSkills.some((skill) => skill.name === 'ultragoal'));
  assert.equal((await fetch(base + '?scope=project')).status, 400);
  const install = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '---\nname: review\ndescription: Review changes\n---\nReview them.' }) });
  assert.equal(install.status, 201);
  const updated = await fetch(base);
  const data = await updated.json() as { data: { skills: Array<{name: string; enabled: boolean}> } };
  assert.equal(data.data.skills[0]?.name, 'review');
  const disable = await fetch(base + '/review', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
  assert.equal(disable.status, 200);
  assert.equal((await fetch(base + '/review', { method: 'DELETE' })).status, 200);
});
