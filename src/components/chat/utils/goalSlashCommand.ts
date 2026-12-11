/** Map the TUI's goal verbs onto the existing authenticated web goal controls.
 * Unknown first words are part of the objective, as in `/goal build a site`.
 * The web app also accepts `create`, `status`, and `complete` as conveniences. */
export type GoalSlashIntent =
  | { kind: 'open' }
  | { kind: 'create'; objective: string }
  | { kind: 'show' }
  | { kind: 'control'; operation: 'pause' | 'resume' | 'complete' | 'drop' };

export function parseGoalSlashArgs(args: string): GoalSlashIntent {
  const trimmed = args.trim();
  if (!trimmed) return { kind: 'open' };
  const match = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(trimmed);
  const verb = match?.[1]?.toLowerCase();
  const rest = match?.[2]?.trim() ?? '';
  if (verb === 'set' || verb === 'create') return rest ? { kind: 'create', objective: rest } : { kind: 'open' };
  if (verb === 'show' || verb === 'status' || verb === 'get') return { kind: 'show' };
  if (verb === 'pause' || verb === 'resume' || verb === 'drop' || verb === 'complete') return { kind: 'control', operation: verb };
  return { kind: 'create', objective: trimmed };
}
