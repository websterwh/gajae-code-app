import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import matter from 'gray-matter';

/**
 * Skills are directories under the runtime's own skill roots, each with a
 * `SKILL.md`. There is no registry and no installed binary to track: the
 * runtime scans these directories when a session starts, so writing the file
 * is the whole of installing a skill.
 *
 * The roots match the runtime's own discovery order - the project's
 * `.gjc/skills` first, then `<agentDir>/skills` - which is why the same name in
 * two scopes is meaningful rather than a conflict.
 */
export const SKILL_SCOPES = ['global', 'project'] as const;
export type SkillScope = (typeof SKILL_SCOPES)[number];

export type PublicSkill = {
  name: string;
  description: string;
  scope: SkillScope;
  /** The slash command the runtime derives from the name. */
  command: string;
  enabled: boolean;
  /** Absolute path of the `SKILL.md`; shown so a relative one is obvious. */
  path: string;
  updatedAt: string | null;
};

export type SkillTarget = { scope: SkillScope; projectPath?: string };

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const MAX_SKILL_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

export function agentSkillsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.GJC_WORKER_AGENT_DIR || path.join(os.homedir(), '.gjc', 'agent'), 'skills');
}

export function skillsDir(scope: SkillScope, projectPath?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (scope === 'project') {
    if (!projectPath) throw new Error('A project path is required for project scope.');
    return path.join(path.resolve(projectPath), '.gjc', 'skills');
  }
  return agentSkillsDir(env);
}

const commandFor = (name: string): string => `/skill:${name}`;

function validName(value: string): boolean {
  return NAME_PATTERN.test(value);
}

async function readSkill(directory: string, entryName: string, scope: SkillScope): Promise<PublicSkill | null> {
  const file = path.join(directory, entryName, 'SKILL.md');
  try {
    const raw = await readFile(file, 'utf8');
    const parsed = matter(raw);
    const rawName = typeof parsed.data.name === 'string' ? parsed.data.name.trim() : entryName;
    const description = typeof parsed.data.description === 'string' ? parsed.data.description.trim() : '';
    if (!rawName || !validName(rawName)) return null;
    const info = await stat(file).catch(() => null);
    return {
      name: rawName,
      description,
      scope,
      command: commandFor(rawName),
      enabled: parsed.data.enabled !== false && parsed.data.hide !== true,
      path: file,
      updatedAt: info ? info.mtime.toISOString() : null,
    };
  } catch {
    return null;
  }
}

export async function listSkills(
  scope: 'all' | SkillScope,
  projectPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicSkill[]> {
  const scopes: SkillScope[] = scope === 'all' ? ['global', 'project'] : [scope];
  const skills: PublicSkill[] = [];
  for (const current of scopes) {
    if (current === 'project' && !projectPath) continue;
    const directory = skillsDir(current, projectPath, env);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const found = await Promise.all(entries
      .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map((entry) => readSkill(directory, entry.name, current)));
    for (const skill of found) {
      // One row per name per scope: a symlink and a directory cannot both own it.
      if (skill && !skills.some((existing) => existing.name === skill.name && existing.scope === skill.scope)) {
        skills.push(skill);
      }
    }
  }
  return skills.sort((left, right) => left.name.localeCompare(right.name) || left.scope.localeCompare(right.scope));
}

/** A size- and time-bounded read of a skill file somebody pasted a URL for. */
async function fetchSkillText(url: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('That is not a valid URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('A skill URL must be http or https.');
  }
  const response = await fetch(parsed, {
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: 'text/plain, text/markdown;q=0.9, */*;q=0.5' },
  });
  if (!response.ok) throw new Error(`That URL answered ${response.status}.`);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > MAX_SKILL_BYTES) throw new Error('That file is too large for a skill.');
  const text = await response.text();
  if (text.length > MAX_SKILL_BYTES) throw new Error('That file is too large for a skill.');
  return text;
}

export type InstallSkillInput = {
  /** Pasted SKILL.md text. */
  text?: string;
  /** Direct URL to a SKILL.md. */
  url?: string;
  name?: string;
  description?: string;
  scope?: SkillScope;
  projectPath?: string;
};

function serializeSkill(
  body: string,
  data: Record<string, unknown>,
  name: string,
  description: string,
): string {
  const frontmatter: Record<string, unknown> = { ...data, name, description };
  // A parsed file's own keys survive, but the two the page manages are always
  // the values the user just confirmed.
  return matter.stringify(`${body.trim()}\n`, frontmatter);
}

export async function installSkill(input: InstallSkillInput, env: NodeJS.ProcessEnv = process.env): Promise<PublicSkill> {
  const scope: SkillScope = input.scope === 'project' ? 'project' : 'global';
  if (scope === 'project' && !input.projectPath) throw new Error('A project path is required for project scope.');

  const raw = input.text?.trim()
    ? input.text
    : input.url
      ? await fetchSkillText(input.url.trim())
      : '';
  if (!raw.trim()) throw new Error('Paste a SKILL.md or give a URL to one.');

  const parsed = matter(raw);
  const name = (input.name?.trim() || (typeof parsed.data.name === 'string' ? parsed.data.name.trim() : '')).trim();
  if (!validName(name)) {
    throw new Error('A skill name must be 1-64 characters of letters, digits, dot, dash or underscore.');
  }
  const description = (input.description?.trim()
    || (typeof parsed.data.description === 'string' ? parsed.data.description.trim() : '')).trim();
  if (!description) {
    throw new Error('A skill needs a description; it is what tells the agent when to load it.');
  }

  const directory = skillsDir(scope, input.projectPath, env);
  const target = path.join(directory, name);
  const existing = await stat(target).catch(() => null);
  if (existing) throw new Error(`A skill named "${name}" already exists in ${scope === 'project' ? 'this project' : 'the global scope'}.`);

  await mkdir(directory, { recursive: true });
  await mkdir(target, { recursive: false });
  const file = path.join(target, 'SKILL.md');
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, serializeSkill(parsed.content, parsed.data, name, description), 'utf8');
  await rename(temporary, file);

  const installed = await readSkill(directory, name, scope);
  if (!installed) throw new Error('The skill was written but could not be read back.');
  return installed;
}

function assertSafeTarget(directory: string, name: string): string {
  if (!validName(name)) throw new Error('Invalid skill name.');
  const target = path.join(directory, name);
  const relative = path.relative(path.resolve(directory), path.resolve(target));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Invalid skill name.');
  return target;
}

export async function removeSkill(
  name: string,
  scope: SkillScope,
  projectPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const directory = skillsDir(scope, projectPath, env);
  const target = assertSafeTarget(directory, name);
  const existing = await stat(target).catch(() => null);
  if (!existing) throw new Error(`No skill named "${name}" is installed there.`);
  await rm(target, { recursive: true, force: true });
}

export async function setSkillEnabled(
  name: string,
  enabled: boolean,
  scope: SkillScope,
  projectPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicSkill> {
  const directory = skillsDir(scope, projectPath, env);
  const file = path.join(assertSafeTarget(directory, name), 'SKILL.md');
  const raw = await readFile(file, 'utf8');
  const parsed = matter(raw);
  const data: Record<string, unknown> = { ...parsed.data, enabled };
  if (enabled) delete data.hide;
  await writeFile(file, matter.stringify(parsed.content, data), 'utf8');
  const updated = await readSkill(directory, name, scope);
  if (!updated) throw new Error('The skill was written but could not be read back.');
  return updated;
}

/**
 * Writes the scope menu's tick set for one skill: every ticked destination gets
 * a copy, and a scope it is no longer ticked in is dropped. This is the same
 * contract the MCP row control uses.
 */
export async function setSkillScopes(
  name: string,
  from: { scope: SkillScope; projectPath?: string },
  targets: SkillTarget[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicSkill[]> {
  if (!validName(name)) throw new Error('Invalid skill name.');
  if (targets.length === 0) throw new Error('Keep at least one scope.');
  const sourceDir = skillsDir(from.scope, from.projectPath, env);
  const source = assertSafeTarget(sourceDir, name);
  const existing = await stat(source).catch(() => null);
  if (!existing) throw new Error(`No skill named "${name}" is installed there.`);

  const wanted = new Set(targets.map((target) => target.scope === 'project' ? `project:${target.projectPath ?? ''}` : 'global'));
  for (const target of targets) {
    const directory = skillsDir(target.scope, target.projectPath, env);
    const destination = assertSafeTarget(directory, name);
    if (path.resolve(destination) === path.resolve(source)) continue;
    await mkdir(directory, { recursive: true });
    await rm(destination, { recursive: true, force: true });
    await cp(source, destination, { recursive: true });
  }

  const sourceKey = from.scope === 'project' ? `project:${from.projectPath ?? ''}` : 'global';
  if (!wanted.has(sourceKey)) await rm(source, { recursive: true, force: true });

  const skills: PublicSkill[] = [];
  for (const target of targets) {
    const directory = skillsDir(target.scope, target.projectPath, env);
    const skill = await readSkill(directory, name, target.scope);
    if (skill) skills.push(skill);
  }
  return skills;
}


/** Install an entire validated registry snapshot, not just its SKILL.md.
 * Reserve a new directory exclusively; never overwrite a local skill. */
export async function installSkillSnapshot(files: { path: string; contents: string }[], target: SkillTarget, env: NodeJS.ProcessEnv = process.env): Promise<PublicSkill> {
  const scope = target.scope;
  const directory = skillsDir(scope, target.projectPath, env);
  if (files.length === 0 || files.length > 200) throw new Error('Invalid or oversized skill package.');
  const seen = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    const parts = file.path.split('/');
    if (file.path.length > 512 || parts.some(part => !/^[A-Za-z0-9._ -]+$/u.test(part) || part === '.' || part === '..' || part.toLowerCase() === '.git') || seen.has(file.path.toLowerCase())) {
      throw new Error('Unsafe or duplicate skill file path.');
    }
    seen.add(file.path.toLowerCase());
    bytes += Buffer.byteLength(file.contents);
    if (bytes > 8 * 1024 * 1024) throw new Error('Skill package is too large.');
  }
  const markdown = files.find(file => file.path === 'SKILL.md');
  if (!markdown || Buffer.byteLength(markdown.contents) > MAX_SKILL_BYTES) throw new Error('The package needs a valid SKILL.md.');
  // Disallow language-tagged frontmatter (gray-matter supports executable
  // JavaScript engines). Registry packages must use ordinary YAML metadata.
  if (!/^---[ \t]*\r?\n/u.test(markdown.contents)) throw new Error('The package needs plain YAML frontmatter.');
  const parsed = matter(markdown.contents);
  const name = typeof parsed.data.name === 'string' ? parsed.data.name.trim() : '';
  if (!validName(name) || typeof parsed.data.description !== 'string' || !parsed.data.description.trim()) throw new Error('The package needs a valid skill name and description.');
  const destination = assertSafeTarget(directory, name);
  await mkdir(directory, { recursive: true });
  try {
    await mkdir(destination, { recursive: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`A skill named "${name}" already exists in this scope.`);
    throw error;
  }
  try {
    // Supporting files first, then the manifest so the runtime does not discover
    // a partially written package. No scripts are executed during installation.
    for (const file of [...files.filter(file => file.path !== 'SKILL.md'), markdown]) {
      const output = path.join(destination, file.path);
      await mkdir(path.dirname(output), { recursive: true });
      await writeFile(output, file.contents, { encoding: 'utf8', flag: 'wx' });
    }
    const installed = await readSkill(directory, name, scope);
    if (!installed) throw new Error('The skill could not be read back.');
    return installed;
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}
