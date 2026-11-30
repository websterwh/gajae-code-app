import { useEffect, useId, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { FolderOpen, Plus, Search } from 'lucide-react';

import type { Project } from '../../../types/app';
import { fuzzyScore } from '../../project-creation-wizard/utils/fuzzy';

type Props = { projects: Project[]; isMobile: boolean; onSelect: (project: Project) => void; onClose: () => void; onCreateProject: () => void; t: TFunction };

export default function SidebarWorkspacePicker({ projects, isMobile, onSelect, onClose, onCreateProject, t }: Props) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const label = t('sessions.chooseWorkspace', { defaultValue: 'Choose workspace for new chat' });
  const matches = query.trim()
    ? projects.flatMap((project) => {
      const nameScore = fuzzyScore(query, project.displayName);
      const pathScore = fuzzyScore(query, project.fullPath ?? '');
      if (nameScore === null && pathScore === null) return [];
      return [{ project, score: Math.max(nameScore === null ? -Infinity : nameScore + 10, pathScore ?? -Infinity) }];
    }).sort((a, b) => b.score - a.score).map(({ project }) => project)
    : projects;
  const active = Math.min(activeIndex, Math.max(0, matches.length - 1));
  const optionId = (index: number) => `${listId}-${index}`;
  useEffect(() => {
    if (!isMobile) input.current?.focus();
  }, [isMobile]);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && !root.current?.contains(target) && !target.closest('[data-sidebar-new-session]')) onClose();
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [onClose]);

  return (
    <div ref={root} className="mx-2 mb-2 flex min-h-0 shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-sm">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          ref={input}
          role="combobox"
          type="search"
          aria-label={label}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={matches.length ? optionId(active) : undefined}
          placeholder={t('projects.searchPlaceholder', { defaultValue: 'Search workspaces' })}
          className="min-w-0 flex-1 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onClose();
              document.querySelector<HTMLElement>('[data-sidebar-new-session]')?.focus();
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (matches[active]) onSelect(matches[active]);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!matches.length) return;
              const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
              setActiveIndex(next);
              document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' });
            }
          }}
        />
      </div>
      <div id={listId} role="listbox" aria-label={label} className="max-h-[min(240px,30dvh)] min-h-0 overflow-y-auto overscroll-contain p-1">
        {matches.length === 0 && <p role="status" className="px-3 py-3 text-xs text-muted-foreground">{t('sessions.noMatchingWorkspaces', { defaultValue: 'No matching workspaces' })}</p>}
        {matches.map((project, index) => (
          <button
            key={project.projectId}
            id={optionId(index)}
            type="button"
            role="option"
            aria-selected={active === index}
            tabIndex={-1}
            className={`flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-sm ${active === index ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60'}`}
            onMouseEnter={() => setActiveIndex(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelect(project)}
          >
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{project.displayName}</span>
              <span className="block truncate text-xs text-muted-foreground">{project.fullPath}</span>
            </span>
          </button>
        ))}
      </div>
      <button type="button" className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground" onClick={onCreateProject}>
        <Plus className="size-4" aria-hidden />{t('tooltips.createProject')}
      </button>
    </div>
  );
}
