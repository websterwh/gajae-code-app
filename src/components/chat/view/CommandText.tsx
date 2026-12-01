import type { ReactNode } from 'react';

import { findAppUiCommand, getLocalCommandNotice, resolveCommandAlias } from '../appUiCommands';
import { parseCommandName } from '../commandDispatchPolicy';

type CommandTextProps = {
  text: string;
  commands?: readonly { name: string }[];
  /** A transparent mirror behind the native textarea; do not change text metrics. */
  overlay?: boolean;
  renderRest?: (text: string) => ReactNode;
};

/** Highlight only an exact, supported leading slash command. Unknown names,
 * paths and ordinary prose stay unchanged, and arguments remain normal text. */
export function CommandText({ text, commands, overlay = false, renderRest = value => value }: CommandTextProps) {
  const parsed = text.startsWith('/') ? parseCommandName(text) : null;
  const canonical = parsed && resolveCommandAlias(parsed.commandName);
  if (!parsed || !canonical || getLocalCommandNotice(parsed.commandName, parsed.args)
      || (!findAppUiCommand(canonical) && !commands?.some(command => command.name === canonical || command.name === parsed.commandName))) {
    return <>{renderRest(text)}</>;
  }

  // The overlay paints a box without changing character widths, wrapping,
  // cursor position or selection in the textarea. The actual draft remains
  // plain text. In the sent message a normal orange pill can include padding.
  return <>
    <span data-command-chip className={overlay
      ? 'rounded-md bg-primary/20 box-decoration-clone shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.45)] text-transparent'
      : 'rounded-md bg-primary/15 box-decoration-clone px-1.5 py-0.5 text-primary font-medium ring-1 ring-inset ring-primary/40'}>{parsed.commandName}</span>
    {renderRest(text.slice(parsed.commandName.length))}
  </>;
}
