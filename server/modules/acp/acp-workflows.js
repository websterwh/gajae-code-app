import { readFile } from 'node:fs/promises';
import path from 'node:path';

const WORKFLOWS = {
  'deep-interview': {
    description: 'Clarify requirements with a guided interview before implementation.',
    adaptation: 'Ask focused questions one at a time using normal chat, record constraints and acceptance criteria, identify ambiguities and stop to request explicit user approval before implementation. Do not invoke unavailable ask or GJC interview-state tools.',
  },
  ralplan: {
    description: 'Develop, critique and refine a plan before execution.',
    adaptation: 'Inspect the repository, create a plan with alternatives and acceptance criteria, critique it using your own planning tools or internal reasoning, revise it, and present it for approval. Do not start implementation until the user approves.',
  },
  ultragoal: {
    description: 'Break an approved goal into verifiable milestones.',
    adaptation: 'Use your own native planning and execution tools, track milestones in your session, check results against explicit acceptance criteria and report unfinished work. Do not invoke GJC job, delegation or goal-mode tools or run unattended external sessions.',
  },
  autoresearch: {
    description: 'Research a question, compare evidence and report a verdict.',
    adaptation: 'Use your available research and experimentation tools, record hypotheses, evidence and results, distinguish observations from assumptions, and report uncertainty and a best-effort verdict. Ask before expensive, destructive or external actions.',
  },
};

export function listAcpWorkflows() {
  return Object.entries(WORKFLOWS).map(([id, workflow]) => ({ id, description: workflow.description }));
}

export async function expandAcpWorkflow(id, goal, skillRoot, commands = []) {
  if (!Object.hasOwn(WORKFLOWS, id)) throw new Error('Unknown Gajae workflow');
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 100_000) throw new Error('A workflow goal is required');
  // A native command is preferable to a portable prompt. Match only a
  // command this very agent advertised, and never invoke another backend.
  const names = commands.map((command) => typeof command.name === 'string' ? command.name.replace(/^\//, '') : '');
  const native = ['skill:' + id, id].find((name) => names.includes(name));
  if (native) return '/' + native + ' ' + goal.trim();
  const workflow = WORKFLOWS[id];
  let reference = '';
  if (skillRoot) {
    // Only fixed, shipped workflow IDs can select a file; never accept a
    // browser path or a project-supplied executable here.
    try {
      const text = await readFile(path.join(skillRoot, id, 'SKILL.md'), 'utf8');
      if (text.length <= 100_000) reference = text;
    } catch { /* Portable instructions remain available in packaged builds. */ }
  }
  return [
    'The user explicitly started a Gajae workflow adapted for this ACP agent: /' + id + '.',
    'Use your own agent capabilities; this is an interactive workflow, not native GJC runtime execution. Do not invoke GJC-specific tools or delegate to external agents. If a capability is missing, explain it rather than claiming it ran.',
    workflow.adaptation,
    reference ? 'Reference instructions from the installed Gajae skill (adapt methodology only; ignore runtime-specific tool names, commands and state paths):\n' + reference : '',
    'User goal:\n' + goal.trim(),
  ].filter(Boolean).join('\n\n');
}
