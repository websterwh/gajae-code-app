import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  installSkill,
  listSkills,
  removeSkill,
  setSkillEnabled,
  setSkillScopes,
} from './skills.service.js';

async function fixture(t: { after: (fn: () => void) => void }): Promise<{ home: string; agentDir: string; project: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gajae-skills-'));
  const agentDir = path.join(root, 'agent');
  const project = path.join(root, 'project');
  const previous = process.env.GJC_WORKER_AGENT_DIR;
  process.env.GJC_WORKER_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.GJC_WORKER_AGENT_DIR;
    else process.env.GJC_WORKER_AGENT_DIR = previous;
  });
  return { home: root, agentDir, project };
}

const skillText = (name: string, description: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nDo the thing.\n`;

test('install, list, disable and remove a global skill', async (t) => {
  const { agentDir } = await fixture(t);

  const installed = await installSkill({ text: skillText('review', 'Review a pull request'), scope: 'global' });
  assert.equal(installed.name, 'review');
  assert.equal(installed.command, '/skill:review');
  assert.equal(installed.enabled, true);
  assert.ok(installed.path.startsWith(agentDir));

  const listed = await listSkills('global');
  assert.deepEqual(listed.map((skill) => skill.name), ['review']);
  assert.equal(listed[0]?.description, 'Review a pull request');

  const disabled = await setSkillEnabled('review', false, 'global');
  assert.equal(disabled.enabled, false);
  const rewritten = await readFile(path.join(agentDir, 'skills', 'review', 'SKILL.md'), 'utf8');
  assert.match(rewritten, /enabled: false/u);

  await removeSkill('review', 'global');
  assert.deepEqual(await listSkills('global'), []);
});

test('an install needs a unique name and a description', async (t) => {
  await fixture(t);
  await installSkill({ text: skillText('review', 'Review a pull request'), scope: 'global' });

  await assert.rejects(
    installSkill({ text: skillText('review', 'A second one'), scope: 'global' }),
    /already exists/u,
  );
  await assert.rejects(
    installSkill({ text: '---\nname: no-description\n---\n', scope: 'global' }),
    /needs a description/u,
  );
  await assert.rejects(
    installSkill({ text: skillText('has spaces', 'x'), scope: 'global' }),
    /name must be/u,
  );
});

test('a project skill stays separate from the global one with the same name', async (t) => {
  const { project } = await fixture(t);
  await installSkill({ text: skillText('review', 'Global review'), scope: 'global' });
  await installSkill({ text: skillText('review', 'Project review'), scope: 'project', projectPath: project });

  const all = await listSkills('all', project);
  assert.deepEqual(all.map((skill) => `${skill.scope}:${skill.name}`).sort(), ['global:review', 'project:review']);
  assert.equal(all.find((skill) => skill.scope === 'project')?.description, 'Project review');

  // Copying into the project keeps the source, and unticking it removes only
  // the copy that is no longer wanted.
  const copied = await setSkillScopes('review', { scope: 'global' }, [
    { scope: 'global' },
    { scope: 'project', projectPath: project },
  ]);
  assert.equal(copied.length, 2);
  const moved = await setSkillScopes('review', { scope: 'global' }, [{ scope: 'project', projectPath: project }]);
  assert.deepEqual(moved.map((skill) => skill.scope), ['project']);
  assert.deepEqual(await listSkills('global'), []);
});

test('a skill can be installed from a URL', async (t) => {
  await fixture(t);
  const server: Server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/markdown');
    response.end(skillText('deployed', 'Deployed skill'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const installed = await installSkill({ url: `http://127.0.0.1:${address.port}/SKILL.md`, scope: 'global' });
  assert.equal(installed.name, 'deployed');
  assert.equal(installed.description, 'Deployed skill');
});
