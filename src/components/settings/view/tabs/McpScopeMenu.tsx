import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, FolderGit2, Globe } from 'lucide-react';

/**
 * Where one MCP server is configured, as the multi-select row control.
 *
 * A native `<select>` can only name one destination, so using a server in the
 * global config and two projects meant adding it three times. This is a
 * checkbox menu instead: every tick is a config the server should exist in, and
 * the tick set is what the server writes.
 *
 * The popup is a body portal with fixed coordinates rather than an absolutely
 * positioned child. Every installed row carries `content-visibility: auto`,
 * which implies paint containment: an in-flow popup was painted inside the
 * row's box and the next row covered it, so most of a long project list was
 * unreachable.
 */
export type McpScopeTarget = { scope: 'global' } | { scope: 'project'; projectPath: string };

type ProjectSummary = { projectId: string; path: string; displayName: string };

type McpScopeMenuProps = {
  name: string;
  ariaLabel: string;
  selected: McpScopeTarget[];
  projects: ProjectSummary[];
  globalLabel: string;
  projectLabel: string;
  disabled?: boolean;
  onChange: (targets: McpScopeTarget[]) => void;
};

const keyOf = (target: McpScopeTarget): string => (
  target.scope === 'global' ? 'global' : `project:${target.projectPath}`
);

const triggerClass = 'inline-flex max-w-56 touch-manipulation items-center gap-1.5 rounded-lg border border-input bg-card px-2 py-1 text-xs text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50';

const MENU_WIDTH = 224;
const MENU_MAX_HEIGHT = 256;
const EDGE = 8;
const GAP = 4;

type MenuPosition = { top: number; left: number; maxHeight: number };

function positionFor(anchor: DOMRect): MenuPosition {
  const left = Math.max(EDGE, Math.min(anchor.left, window.innerWidth - MENU_WIDTH - EDGE));
  const below = window.innerHeight - anchor.bottom - GAP - EDGE;
  const above = anchor.top - GAP - EDGE;
  // Open upward when there is materially more room there, so a row near the
  // bottom of the dialog does not get a four-pixel menu.
  if (below < 160 && above > below) {
    return { top: Math.max(EDGE, anchor.top - GAP - Math.min(MENU_MAX_HEIGHT, above)), left, maxHeight: Math.min(MENU_MAX_HEIGHT, above) };
  }
  return { top: anchor.bottom + GAP, left, maxHeight: Math.min(MENU_MAX_HEIGHT, Math.max(0, below)) };
}

export default function McpScopeMenu({
  name,
  ariaLabel,
  selected,
  projects,
  globalLabel,
  projectLabel,
  disabled,
  onChange,
}: McpScopeMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition>({ top: 0, left: 0, maxHeight: MENU_MAX_HEIGHT });
  const trigger = useRef<HTMLButtonElement | null>(null);
  const popup = useRef<HTMLDivElement | null>(null);
  const popupId = useId();
  const checked = new Set(selected.map(keyOf));

  useLayoutEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (rect) setPosition(positionFor(rect));
    };
    update();
    window.addEventListener('resize', update);
    // Capture: the settings dialog scrolls its own pane, not the window.
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const closeForPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (trigger.current?.parentElement?.contains(target) || popup.current?.contains(target)) return;
      setOpen(false);
    };
    const closeForEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Capture, and stop here: the settings dialog also listens for Escape in
      // the capture phase, and one press should close the menu it is over
      // rather than the whole dialog.
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    // Capture travels window -> document, so listening on the window wins
    // against the dialog's own document-capture Escape handler.
    document.addEventListener('mousedown', closeForPointer);
    window.addEventListener('keydown', closeForEscape, true);
    return () => {
      document.removeEventListener('mousedown', closeForPointer);
      window.removeEventListener('keydown', closeForEscape, true);
    };
  }, [open]);

  const labelFor = (target: McpScopeTarget): string => (
    target.scope === 'global'
      ? globalLabel
      : projects.find((project) => project.path === target.projectPath)?.displayName
        ?? target.projectPath.split('/').filter(Boolean).at(-1)
        ?? projectLabel
  );
  // The summary names the destinations rather than counting them: "Global,
  // shipping" says where the server is, which is the question this control
  // answers.
  const summary = selected.length > 0 ? selected.map(labelFor).join(', ') : projectLabel;

  const toggle = (target: McpScopeTarget) => {
    const key = keyOf(target);
    // The last tick stays: a server with no scope has nowhere to live, and
    // removing it is the row's Remove button, not an empty menu.
    if (checked.has(key) && checked.size === 1) return;
    const next = checked.has(key)
      ? selected.filter((current) => keyOf(current) !== key)
      : [...selected.filter((current) => keyOf(current) !== key), target];
    onChange(next);
  };

  const option = (target: McpScopeTarget, label: string, Icon: typeof Globe) => {
    const isChecked = checked.has(keyOf(target));
    return (
      <button
        key={keyOf(target)}
        type="button"
        role="menuitemcheckbox"
        aria-checked={isChecked}
        onClick={() => toggle(target)}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent focus:bg-accent focus:outline-hidden"
      >
        <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${isChecked ? 'border-primary bg-primary text-primary-foreground' : 'border-input'}`}>
          {isChecked && <Check className="h-3 w-3" aria-hidden />}
        </span>
        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
    );
  };

  return (
    <div className="relative inline-flex">
      <button
        ref={trigger}
        type="button"
        aria-label={`${ariaLabel} ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className={triggerClass}
        title={summary}
      >
        <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate">{summary}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && createPortal(
        <div
          ref={popup}
          id={popupId}
          role="menu"
          style={{ top: position.top, left: position.left, maxHeight: position.maxHeight, width: MENU_WIDTH }}
          // Above the settings dialog (z-9999), which is this control's only home.
          className="fixed z-10000 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {option({ scope: 'global' }, globalLabel, Globe)}
          {projects.map((project) => option(
            { scope: 'project', projectPath: project.path },
            project.displayName,
            FolderGit2,
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
