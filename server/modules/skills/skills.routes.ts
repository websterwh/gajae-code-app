import express, { type Response } from 'express';

import { asyncHandler } from '@/shared/utils.js';
import { GJC_BUNDLED_SKILLS } from '@/gjc-engine.js';

import {
  SKILL_SCOPES,
  installSkill,
  listSkills,
  removeSkill,
  setSkillEnabled,
  setSkillScopes,
  type SkillScope,
  type SkillTarget,
} from './skills.service.js';

import { createSkillsRegistry } from './skills-registry.service.js';

const registry = createSkillsRegistry();

const fail = (response: Response, status: number, code: string, message: string) => response
  .status(status)
  .json({ success: false, error: { code, message } });

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'The request failed.');

/** Express types a route parameter as `string | string[]`; only one name is addressed. */
const nameOf = (value: string | string[] | undefined): string => (typeof value === 'string' ? value : '');

/**
 * Status follows the message, because the service speaks in the same terms the
 * page shows: a name that already exists is a conflict, a missing one is a 404,
 * and everything else is a bad request.
 */
function statusFor(message: string): number {
  if (/already exists/iu.test(message)) return 409;
  if (/no skill named/iu.test(message)) return 404;
  return 400;
}

const scopeOf = (value: unknown): 'all' | SkillScope => (
  value === 'project' || value === 'all' ? value : 'global'
);

const projectOf = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
);

function targetsOf(value: unknown): SkillTarget[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): SkillTarget[] => {
    if (!entry || typeof entry !== 'object') return [];
    const record = entry as Record<string, unknown>;
    if (record.scope === 'global') return [{ scope: 'global' }];
    if (record.scope === 'project' && typeof record.projectPath === 'string' && record.projectPath.trim()) {
      return [{ scope: 'project', projectPath: record.projectPath.trim() }];
    }
    return [];
  });
}

export default function createSkillsRouter() {
  const router = express.Router();

  router.get('/', asyncHandler(async (request, response) => {
    const scope = scopeOf(request.query.scope);
    const projectPath = projectOf(request.query.projectPath);
    // "all" without a project is the global config: that is what the page shows
    // while no project is selected yet, rather than an error over an empty table.
    if (scope === 'project' && !projectPath) {
      return fail(response, 400, 'PROJECT_PATH_REQUIRED', 'A project path is required for project scope.');
    }
    const skills = await listSkills(scope, projectPath);
    return response.json({ success: true, data: { skills, bundledSkills: scope === 'project' ? [] : GJC_BUNDLED_SKILLS, scope, projectPath: projectPath ?? null } });
  }));

  router.get('/registry/search', asyncHandler(async (request, response) => {
    try {
      const skills = await registry.search(typeof request.query.q === 'string' ? request.query.q : '');
      return response.json({ success: true, data: { skills } });
    } catch (error) {
      return fail(response, 400, 'SKILL_REGISTRY_SEARCH_FAILED', messageOf(error));
    }
  }));

  router.post('/registry/install', asyncHandler(async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    try {
      const skill = await registry.install(typeof body.id === 'string' ? body.id : '', {
        scope: body.scope === 'project' ? 'project' : 'global',
        projectPath: projectOf(body.projectPath),
      });
      return response.status(201).json({ success: true, data: { skill } });
    } catch (error) {
      const message = messageOf(error);
      return fail(response, statusFor(message), 'SKILL_REGISTRY_INSTALL_FAILED', message);
    }
  }));

  router.post('/', asyncHandler(async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    try {
      const skill = await installSkill({
        text: typeof body.text === 'string' ? body.text : undefined,
        url: typeof body.url === 'string' ? body.url : undefined,
        name: typeof body.name === 'string' ? body.name : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        scope: SKILL_SCOPES.includes(body.scope as SkillScope) ? body.scope as SkillScope : 'global',
        projectPath: projectOf(body.projectPath),
      });
      return response.status(201).json({ success: true, data: { skill } });
    } catch (error) {
      const message = messageOf(error);
      return fail(response, statusFor(message), 'SKILL_INSTALL_FAILED', message);
    }
  }));

  router.post('/:name/scopes', asyncHandler(async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const scope = body.scope === 'project' ? 'project' : 'global';
    const projectPath = projectOf(body.projectPath);
    if (scope === 'project' && !projectPath) {
      return fail(response, 400, 'PROJECT_PATH_REQUIRED', 'A project path is required for project scope.');
    }
    try {
      const skills = await setSkillScopes(nameOf(request.params.name), { scope, projectPath }, targetsOf(body.targets));
      return response.json({ success: true, data: { skills } });
    } catch (error) {
      const message = messageOf(error);
      return fail(response, statusFor(message), 'SKILL_MOVE_FAILED', message);
    }
  }));

  router.patch('/:name', asyncHandler(async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const scope = body.scope === 'project' ? 'project' : 'global';
    const projectPath = projectOf(body.projectPath);
    if (scope === 'project' && !projectPath) {
      return fail(response, 400, 'PROJECT_PATH_REQUIRED', 'A project path is required for project scope.');
    }
    if (typeof body.enabled !== 'boolean') {
      return fail(response, 400, 'SKILL_PATCH_INVALID', 'Only the enabled switch can be changed here.');
    }
    try {
      const skill = await setSkillEnabled(nameOf(request.params.name), body.enabled, scope, projectPath);
      return response.json({ success: true, data: { skill } });
    } catch (error) {
      const message = messageOf(error);
      return fail(response, statusFor(message), 'SKILL_UPDATE_FAILED', message);
    }
  }));

  router.delete('/:name', asyncHandler(async (request, response) => {
    const scope = request.query.scope === 'project' ? 'project' : 'global';
    const projectPath = projectOf(request.query.projectPath);
    if (scope === 'project' && !projectPath) {
      return fail(response, 400, 'PROJECT_PATH_REQUIRED', 'A project path is required for project scope.');
    }
    try {
      await removeSkill(nameOf(request.params.name), scope, projectPath);
      return response.json({ success: true, data: { removed: true } });
    } catch (error) {
      const message = messageOf(error);
      return fail(response, statusFor(message), 'SKILL_REMOVE_FAILED', message);
    }
  }));

  return router;
}
