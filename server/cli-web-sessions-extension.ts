import type { ExtensionAPI, ExtensionCommandContext } from '@gajae-code/coding-agent/extensibility/extensions/types';

import { listWebCliSessions, type WebCliSession } from './cli-web-sessions.js';

export async function selectWebSession(args: string, ctx: Pick<ExtensionCommandContext, 'hasUI' | 'isIdle' | 'ui' | 'switchSession'>, list = listWebCliSessions): Promise<void> {
  if (!ctx.hasUI) return;
  if (!ctx.isIdle()) { ctx.ui.notify('Wait for the current turn to finish before switching conversations.', 'warning'); return; }
  try {
    const filter = args.trim().toLowerCase();
    const rows = (await list()).filter(row => `${row.title} ${row.workspace} ${row.nativeId}`.toLowerCase().includes(filter));
    if (!rows.length) { ctx.ui.notify('No matching web conversations with saved transcripts.', 'info'); return; }
    const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').slice(0, 160);
    const label = (row: WebCliSession) => `${clean(row.title)} · ${clean(row.workspace)} · ${clean(row.nativeId)}`;
    const selected = await ctx.ui.select('Resume web conversation', rows.map(label));
    const row = rows.find(candidate => label(candidate) === selected);
    if (row) await ctx.switchSession(row.file);
  } catch (error) { ctx.ui.notify(`Could not resume web conversation: ${error instanceof Error ? error.message : String(error)}`, 'error'); }
}

/** Supported CLI extension; native SDK command and ownership rules remain intact. */
export default function webSessions(api: ExtensionAPI): void {
  api.registerCommand('web-resume', { description: 'Resume web conversations across workspaces, including worktrees', handler: selectWebSession });
}
