/**
 * App-level slash commands.
 *
 * GJC's TUI ships slash commands (e.g. /resume, /sessions, /new) that only
 * drive terminal UI — they have no headless text-runtime handler, so the
 * server-side catalog (server/modules/providers/gjc-command-catalog.ts) can
 * never dispatch them through the Bun worker. This registry gives those
 * commands app-native equivalents instead: each entry appears in the slash
 * menu and, when selected or typed, runs a local UI action rather than being
 * forwarded to the model.
 *
 * To add another one: add an action id + registry entry here and wire the
 * action in the `AppUiCommandActions` implementor (useChatComposerState).
 * App entries take precedence over same-named server commands in the menu.
 *
 * TUI-only commands with no sensible app affordance get a typed-input notice
 * (TUI_ONLY_COMMAND_NOTICES) so they are not silently sent to the model as
 * plain prompts.
 */

type AppUiCommandActionId =
  | 'open-session-picker'
  | 'start-new-chat'
  | 'open-settings'
  | 'open-memory-settings'
  | 'run-mempalace'
  | 'open-model-picker'
  | 'open-cost-modal'
  | 'fork-session'
  | 'retry-last-turn'
  | 'open-side-chat'
  | 'rename-session'
  | 'move-session'
  | 'open-session-tree'
  | 'open-goal-controls'
  | 'run-shell-command';

export type AppUiCommand = {
  name: string;
  description: string;
  namespace: 'app';
  type: 'app';
  actionId: AppUiCommandActionId;
  /**
   * When false, a typed invocation WITH arguments (e.g. "/model gpt-x") is
   * not intercepted and flows to the provider text runtime instead, mirroring
   * the TUI where the bare command opens a selector but arguments act
   * directly.
   */
  interceptWithArgs?: boolean;
  /**
   * When true, the command is meaningless without arguments (e.g. `/run`), so
   * choosing it from the menu inserts it for typing instead of running it bare.
   */
  requiresArguments?: boolean;
};

export type AppUiCommandActions = {
  openSessionPicker: () => void;
  startNewChat: () => void;
  openSettings: () => void;
  openMemorySettings: () => void;
  openModelPicker: () => void;
  openCostModal: () => void;
  forkSession: () => void;
  /** Re-runs the turn the transcript ends on, as GJC's `/retry` does. */
  retryLastTurn: () => void;
  /** Opens the ephemeral side chat with its first question. */
  openSideChat: (question: string) => void;
  /** Retitles the open conversation, as the sidebar's rename does. */
  renameSession: (title: string) => void;
  /** Repoints the conversation at another folder, as the CLI's `/move` does. */
  moveSession: (folder: string) => void;
  /** Opens the conversation's prompts, filtered by the typed query. */
  openSessionTree: (query: string) => void;
  /** Handles `/goal`, including objective and lifecycle forms, in this app session. */
  openGoalControls: (args: string) => void;
  /** Runs one shell command in the session's project and reports the result. */
  runShellCommand: (command: string) => void;
  /** Runs a MemPalace command in the session's project. */
  runMempalace: (args: string) => void;
};

export const APP_UI_COMMANDS: readonly AppUiCommand[] = [
  {
    name: '/resume',
    description: 'Resume a previous session (opens the session picker)',
    namespace: 'app',
    type: 'app',
    actionId: 'open-session-picker',
  },
  {
    name: '/sessions',
    description: "Browse this project's sessions",
    namespace: 'app',
    type: 'app',
    actionId: 'open-session-picker',
  },
  {
    name: '/new',
    description: 'Start a new session',
    namespace: 'app',
    type: 'app',
    actionId: 'start-new-chat',
  },
  {
    name: '/btw',
    description: 'Ask a side question without changing this conversation',
    namespace: 'app',
    type: 'app',
    actionId: 'open-side-chat',
    requiresArguments: true,
  },
  {
    name: '/settings',
    description: 'Open app settings',
    namespace: 'app',
    type: 'app',
    actionId: 'open-settings',
  },
  {
    name: '/memory',
    description: 'Set up memory: local markdown, Hindsight or MemPalace',
    namespace: 'app',
    type: 'app',
    actionId: 'open-memory-settings',
    // Bare `/memory` opens the page; `/memory mm list` and the other forms are
    // the runtime's own memory subcommands and must keep reaching it.
    interceptWithArgs: false,
  },
  {
    name: '/mempalace',
    description: 'Run a MemPalace command here, e.g. /mempalace init',
    namespace: 'app',
    type: 'app',
    actionId: 'run-mempalace',
    requiresArguments: true,
  },
  {
    name: '/model',
    description: 'Choose the model preset (opens the model picker)',
    namespace: 'app',
    type: 'app',
    actionId: 'open-model-picker',
    interceptWithArgs: false,
  },
  {
    name: '/cost',
    description: 'Review token usage for the active session',
    namespace: 'app',
    type: 'app',
    actionId: 'open-cost-modal',
  },
  {
    name: '/fork',
    description: 'Continue this session in a new one (native fork)',
    namespace: 'app',
    type: 'app',
    actionId: 'fork-session',
    interceptWithArgs: false,
  },
  {
    name: '/retry',
    description: 'Rerun last turn',
    namespace: 'app',
    type: 'app',
    actionId: 'retry-last-turn',
  },
  {
    name: '/rename',
    description: 'Rename this conversation',
    namespace: 'app',
    type: 'app',
    actionId: 'rename-session',
    // A bare /rename has nothing to apply, so the menu inserts it for typing.
    requiresArguments: true,
  },
  {
    name: '/move',
    description: 'Move this conversation to a different folder',
    namespace: 'app',
    type: 'app',
    actionId: 'move-session',
    // A bare /move has no destination, so the menu inserts it for typing.
    requiresArguments: true,
  },
  {
    name: '/tree',
    description: 'Browse the prompts in this conversation',
    namespace: 'app',
    type: 'app',
    actionId: 'open-session-tree',
  },
  {
    name: '/goal',
    description: 'Create or manage a goal in this session (set, show, pause, resume, drop)',
    namespace: 'app',
    type: 'app',
    actionId: 'open-goal-controls',
  },
  {
    name: '/run',
    description: 'Run a shell command here and show its output',
    namespace: 'app',
    type: 'app',
    actionId: 'run-shell-command',
    requiresArguments: true,
  },
];

const APP_UI_COMMANDS_BY_NAME = new Map(
  APP_UI_COMMANDS.map((command) => [command.name, command]),
);

export const findAppUiCommand = (commandName: string): AppUiCommand | undefined =>
  APP_UI_COMMANDS_BY_NAME.get(commandName);

export const isAppUiCommand = (command: { type?: unknown }): boolean =>
  command.type === 'app';

export function runAppUiCommand(command: AppUiCommand, actions: AppUiCommandActions, args = ''): void {
  switch (command.actionId) {
    case 'open-session-picker':
      actions.openSessionPicker();
      break;
    case 'start-new-chat':
      actions.startNewChat();
      break;
    case 'open-settings':
      actions.openSettings();
      break;
    case 'open-memory-settings':
      actions.openMemorySettings();
      break;
    case 'run-mempalace':
      actions.runMempalace(args);
      break;
    case 'open-model-picker':
      actions.openModelPicker();
      break;
    case 'open-cost-modal':
      actions.openCostModal();
      break;
    case 'fork-session':
      actions.forkSession();
      break;
    case 'open-side-chat':
      actions.openSideChat(args.trim());
      break;
    case 'retry-last-turn':
      // The runtime's retry takes no operands: the turn being re-run already
      // holds its prompt, so arguments typed after the command are ignored
      // rather than becoming a second prompt.
      actions.retryLastTurn();
      break;
    case 'rename-session':
      actions.renameSession(args.trim());
      break;
    case 'move-session':
      actions.moveSession(args.trim());
      break;
    case 'open-session-tree':
      // `/tree fix auth` opens the browser already filtered, which is the one
      // thing the bare command could not do in the terminal either.
      actions.openSessionTree(args.trim());
      break;
    case 'open-goal-controls':
      actions.openGoalControls(args.trim());
      break;
    case 'run-shell-command':
      actions.runShellCommand(args);
      break;
  }
}

/**
 * Runtime command aliases, mirroring `aliases` in the upstream builtin
 * registry. The composer resolves these before looking anything up, so an
 * alias behaves exactly like the name it stands for instead of falling
 * through to the model as prose.
 *
 * `/models` and `/contribution-prep` also resolve server-side (see
 * GJC_APP_BUILTIN_COMMAND_ALIASES) because their canonical commands have text
 * handlers; resolving here as well is what makes bare `/models` open the model
 * picker rather than printing a text summary.
 */
export const RUNTIME_COMMAND_ALIASES: Readonly<Record<string, string>> = {
  '/models': '/model',
  '/contribution-prep': '/contribute-pr',
  '/bg': '/background',
  '/quit': '/exit',
};

export function resolveCommandAlias(commandName: string): string {
  return RUNTIME_COMMAND_ALIASES[commandName] ?? commandName;
}

/**
 * GJC TUI-only commands with no app equivalent. Typing one gets a local
 * notice instead of being silently forwarded to the model as a plain prompt.
 * Values are optional extra hints appended to the generic notice.
 */
export const TUI_ONLY_COMMAND_HINTS: Readonly<Record<string, string>> = {
  '/agents': '',
  '/monitors': '',
  '/background': 'App sessions already keep running when you navigate away.',
  '/debug': '',
  '/copy': 'Each message has a copy button, offering plain text or markdown.',

  '/drop': 'Delete a session from the sidebar; hover it for archive and delete.',
  '/hotkeys': 'Open the command palette (Cmd/Ctrl+K) to see what is available.',
  '/theme': 'Use the command palette (Cmd/Ctrl+K) to toggle the theme.',
  '/pet': '',
  '/exit': '',
  '/help': 'Type "/" to browse every command available here.',
};

export function getTuiOnlyCommandNotice(commandName: string): string | null {
  const hint = TUI_ONLY_COMMAND_HINTS[commandName];
  if (hint === undefined) return null;
  const base = `\`${commandName}\` is a GJC terminal (TUI) command and is not available in the app.`;
  return hint ? `${base} ${hint}` : base;
}

/**
 * Commands and command FORMS the app answers itself rather than dispatching.
 *
 * `/notify on|off` is the one form of `/notify` the upstream builtin does not
 * consume — it returns the text as a residual prompt so GJC's notifications
 * extension can own the session-local toggle for its terminal/Telegram daemon.
 * The app runs its own notification stack (server/modules/notifications) and
 * opts out of that daemon, so with no consumer the residual reached the model
 * as prose. Every other `/notify` verb is consumed upstream and still
 * dispatches normally.
 *
 * Keys are either a command name or "<command> <verb>"; the more specific form
 * wins.
 */
export const APP_UNSUPPORTED_COMMAND_HINTS: Readonly<Record<string, string>> = {
  '/init': 'Generating AGENTS.md requires the GJC terminal until headless init is available.',
  '/notify on': 'The app delivers its own notifications — manage them in Settings → Notifications.',
  '/notify off': 'The app delivers its own notifications — manage them in Settings → Notifications.',
  '/skill:team': 'It drives workers through tmux panes, which this app cannot show. Run `gjc` in a terminal for that, or use `/skill:ultragoal` here.',
  '/transcript': 'Use the current chat and session history; the runtime transcript browser is TUI-only.',
};

function getAppUnsupportedCommandNotice(commandForm: string): string | null {
  const hint = APP_UNSUPPORTED_COMMAND_HINTS[commandForm];
  if (hint === undefined) return null;
  const base = `\`${commandForm}\` is not available in the app.`;
  return hint ? `${base} ${hint}` : base;
}

/**
 * The single local-notice lookup both `chat.send` producers use. Resolves the
 * alias first so `/quit` answers as `/exit` does, then prefers a form-level
 * decline (`/notify on`) over a command-level one.
 */
export function getLocalCommandNotice(commandName: string, args = ''): string | null {
  const canonical = resolveCommandAlias(commandName);
  const verb = args.trim().split(/\s+/, 1)[0]?.toLowerCase();
  return (verb ? getAppUnsupportedCommandNotice(`${canonical} ${verb}`) : null)
    ?? getTuiOnlyCommandNotice(canonical)
    ?? getAppUnsupportedCommandNotice(canonical);
}

/**
 * Whether the slash menu should advertise this command.
 *
 * The menu and the typed-input path share one rule: anything the app answers
 * with a local "not available" notice is not offered in the menu either.
 * Keeping both off `getLocalCommandNotice` means a single map edit moves a
 * command in or out of the app's supported surface, and the two can never
 * disagree about what the app supports.
 */
export function isAppUsableCommand(commandName: string): boolean {
  return getLocalCommandNotice(commandName) === null;
}
