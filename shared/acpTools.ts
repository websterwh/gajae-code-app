/** ACP tool kinds are protocol metadata; titles are display text, not tool ids. */
export function acpToolName(tool: { kind?: unknown; title?: unknown } | null | undefined): string {
  switch (tool?.kind) {
    case 'execute': return 'bash';
    case 'read': return 'read';
    case 'edit': return 'edit';
    case 'delete': return 'delete';
    case 'move': return 'move';
    case 'search': return 'grep';
    case 'fetch': return 'fetch';
    default: return 'agent_tool';
  }
}

/** Normalize display fields while retaining the agent's original parameters. */
export function acpToolInput(toolName: string, value: unknown, title?: unknown): Record<string, unknown> {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const result = { ...input };
  if (toolName === 'bash') result.command = input.command ?? input.CommandLine ?? input.command_line ?? input.commandLine ?? title ?? '';
  const file = input.file_path ?? input.path ?? input.Path ?? input.TargetFile ?? input.AbsolutePath;
  if (file !== undefined) { result.file_path = file; result.path = file; }
  if (input.StartLine !== undefined) result.offset = input.StartLine;
  if (typeof input.StartLine === 'number' && typeof input.EndLine === 'number') result.limit = input.EndLine - input.StartLine + 1;
  if (!Object.keys(result).length && typeof title === 'string') result.title = title;
  return result;
}
