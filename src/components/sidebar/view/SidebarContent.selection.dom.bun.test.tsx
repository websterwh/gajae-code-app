import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';

import type { Project, ProjectSession } from '../../../types/app';

import SidebarContent from './SidebarContent';
import { makeSidebarT, sidebarContentPropsFixture, sidebarProjectsFixture } from './SidebarContent.testFixture';

/*
 * A running conversation is listed twice: in Work and under its workspace.
 * Exactly one row may look selected, and it is the one the user clicked.
 */

afterEach(() => { cleanup(); localStorage.removeItem('sidebar-view-mode'); localStorage.removeItem('sidebar-width'); });

function Harness({ t, initial }: { t: TFunction; initial: ProjectSession | null }) {
  const base = sidebarContentPropsFixture(t);
  const [selectedSession, setSelectedSession] = useState<ProjectSession | null>(initial);
  const [selectedProject, setSelectedProject] = useState<Project | null>(initial ? sidebarProjectsFixture[0] : null);
  const [editingSession, setEditingSession] = useState<string | null>(null);
  const [editingSessionName, setEditingSessionName] = useState('');
  return (
    <MemoryRouter>
      <SidebarContent
        {...base}
        projectListProps={{
          ...base.projectListProps,
          selectedSession,
          selectedProject,
          editingSession, editingSessionName,
          onStartEditingSession: (id, name) => { setEditingSession(id); setEditingSessionName(name); },
          onEditingSessionNameChange: setEditingSessionName,
          onCancelEditingSession: () => setEditingSession(null),
          onSaveEditingSession: () => setEditingSession(null),
          onNewSession: (project) => { setSelectedProject(project); setSelectedSession(null); },
          onSessionSelect: (session) => setSelectedSession(session),
          onProjectSelect: (project) => setSelectedProject(project),
        }}
      />
    </MemoryRouter>
  );
}

const TITLE = 'Implement navigation cleanup';

/** Where each highlighted row lives: `work` or `tree`. */
function highlighted(): string[] {
  return Array.from(document.querySelectorAll('[data-session-status]'))
    .filter((row) => row.classList.contains('bg-accent'))
    .map((row) => (row.closest('#sidebar-work-content') ? 'work' : 'tree'));
}

const rowLink = (where: 'work' | 'tree') => screen.getAllByRole('link', { name: TITLE })
  .find((link) => Boolean(link.closest('#sidebar-work-content')) === (where === 'work'))!;

test('only the list the conversation was picked from shows it selected', async () => {
  const t = await makeSidebarT();
  render(<Harness t={t} initial={null} />);
  assert.equal(screen.getAllByRole('link', { name: TITLE }).length, 2, 'listed in Work and in the tree');

  fireEvent.click(rowLink('work'));
  assert.deepEqual(highlighted(), ['work']);

  fireEvent.click(rowLink('tree'));
  assert.deepEqual(highlighted(), ['tree']);
});

test('a selection from elsewhere belongs to the tree, and the workspace row stays plain', async () => {
  const t = await makeSidebarT();
  const session = { ...sidebarProjectsFixture[0].sessions![0], __provider: 'gjc' as const };
  render(<Harness t={t} initial={session} />);

  assert.deepEqual(highlighted(), ['tree']);
  const workspaceRow = screen.getByRole('button', { name: /Alpha Workspace/ });
  assert.equal(workspaceRow.classList.contains('bg-accent'), false, 'a folder is not a second selection');
});

test('the sessions view lists each conversation once and can choose a new chat workspace', async () => {
  const t = await makeSidebarT();
  render(<Harness t={t} initial={null} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
  assert.equal(screen.getAllByRole('link', { name: TITLE }).length, 1);
  assert.equal(document.getElementById('sidebar-projects-content'), null);
  assert.ok(document.querySelector('[data-slot="session-project"]'));
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
  const chooser = screen.getByRole('combobox', { name: 'Choose workspace for new chat' });
  fireEvent.change(chooser, { target: { value: 'btw' } });
  assert.equal(screen.getAllByRole('option').length, 1);
  assert.match(screen.getByRole('option').textContent ?? '', /Beta Workspace/);
  fireEvent.keyDown(chooser, { key: 'Enter' });
  assert.equal(screen.queryByRole('combobox', { name: 'Choose workspace for new chat' }), null);
  fireEvent.click(screen.getByRole('button', { name: 'Workspace view' }));
  assert.equal(screen.getAllByRole('link', { name: TITLE }).length, 2);
});

test('workspace list stays visible and the create button sits beside the conversation filter', async () => {
  const t = await makeSidebarT();
  const base = sidebarContentPropsFixture(t);
  let created = 0;
  render(<MemoryRouter><SidebarContent {...base} onCreateProject={() => { created += 1; }} /></MemoryRouter>);
  const filter = screen.getByRole('searchbox', { name: 'Filter conversations' });
  const add = screen.getByRole('button', { name: 'Create project' });
  assert.equal(filter.parentElement?.parentElement, add.parentElement);
  assert.equal(filter.parentElement?.nextElementSibling, add);
  assert.equal(document.querySelector('[aria-controls="sidebar-projects-content"]'), null);
  assert.ok(screen.getByRole('region', { name: 'Workspaces' }));
  fireEvent.click(add);
  assert.equal(created, 1);
  fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
  assert.equal(screen.queryByRole('button', { name: 'Create project' }), null);
  fireEvent.click(screen.getByRole('button', { name: 'Workspace view' }));
  assert.ok(screen.getByRole('region', { name: 'Workspaces' }));
  assert.ok(screen.getByRole('button', { name: 'Create project' }));
});

test('renaming a duplicated session opens only the editor in the clicked list', async () => {
  const t = await makeSidebarT();
  render(<Harness t={t} initial={null} />);
  const row = rowLink('work').closest('[data-session-status]') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: 'Conversation actions' }));
  fireEvent.click(screen.getByText('Rename conversation'));
  const editors = document.querySelectorAll('[data-session-status] input');
  assert.equal(editors.length, 1);
  assert.ok(editors[0].closest('#sidebar-work-content'));
  fireEvent.change(editors[0], { target: { value: 'Renamed' } });
  fireEvent.keyDown(editors[0], { key: 'Enter' });
  assert.equal(document.querySelectorAll('[data-session-status] input').length, 0);
});


test('sidebar width is keyboard adjustable, bounded and restored after remount', async () => {
  const t = await makeSidebarT();
  const view = render(<Harness t={t} initial={null} />);
  const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
  assert.equal(handle.getAttribute('aria-valuenow'), '288');
  fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
  assert.equal(handle.getAttribute('aria-valuenow'), '328');
  assert.equal(screen.getByTestId('sidebar-resizable-frame').style.width, '328px');
  assert.equal(localStorage.getItem('sidebar-width'), '328');
  fireEvent.keyDown(handle, { key: 'Home' });
  assert.equal(handle.getAttribute('aria-valuenow'), '220');
  fireEvent.keyDown(handle, { key: 'End' });
  assert.equal(handle.getAttribute('aria-valuenow'), handle.getAttribute('aria-valuemax'));
  fireEvent.doubleClick(handle);
  assert.equal(handle.getAttribute('aria-valuenow'), '288');
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  view.unmount();
  render(<Harness t={t} initial={null} />);
  assert.equal(screen.getByRole('separator', { name: 'Resize sidebar' }).getAttribute('aria-valuenow'), '298');
});

test('workspace picker supports path matching, empty results and Escape', async () => {
  const t = await makeSidebarT();
  render(<Harness t={t} initial={null} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
  const picker = screen.getByRole('combobox', { name: 'Choose workspace for new chat' });
  fireEvent.change(picker, { target: { value: '/w/b' } });
  assert.equal(screen.getAllByRole('option').length, 1);
  assert.match(screen.getByRole('option').textContent ?? '', /Beta Workspace/);
  fireEvent.change(picker, { target: { value: 'zzzzzzz' } });
  assert.equal(screen.queryAllByRole('option').length, 0);
  assert.ok(screen.getByText('No matching workspaces'));
  fireEvent.keyDown(picker, { key: 'Escape' });
  assert.equal(screen.queryByRole('combobox', { name: 'Choose workspace for new chat' }), null);
});


test('dragging the sidebar divider updates width and saves it on release', async () => {
  const t = await makeSidebarT();
  render(<Harness t={t} initial={null} />);
  const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
  // A synthetic pointer does not own a real browser capture. Exercise the
  // same pointer event handlers without asking the test DOM to capture it.
  Object.defineProperty(handle, 'setPointerCapture', { value: () => {} });
  fireEvent.pointerDown(handle, { pointerId: 7, button: 0, clientX: 288 });
  fireEvent.pointerMove(handle, { pointerId: 7, clientX: 338 });
  assert.equal(handle.getAttribute('aria-valuenow'), '338');
  fireEvent.pointerUp(handle, { pointerId: 7, clientX: 338 });
  assert.equal(localStorage.getItem('sidebar-width'), '338');
  fireEvent.pointerMove(handle, { pointerId: 7, clientX: 400 });
  assert.equal(handle.getAttribute('aria-valuenow'), '338');
});

test('mobile sidebar keeps its drawer width and has no desktop resize handle', async () => {
  const t = await makeSidebarT();
  const base = sidebarContentPropsFixture(t);
  render(<MemoryRouter><SidebarContent {...base} isMobile projectListProps={{ ...base.projectListProps, isMobile: true }} /></MemoryRouter>);
  assert.equal(screen.queryByRole('separator', { name: 'Resize sidebar' }), null);
  assert.equal(screen.getByTestId('sidebar-resizable-frame').style.width, '');
});


test('expanding a different workspace does not navigate or start a new conversation', async () => {
  const t = await makeSidebarT();
  const base = sidebarContentPropsFixture(t);
  const session = { ...sidebarProjectsFixture[0].sessions![0], __provider: 'gjc' as const };
  const toggled: string[] = [];
  const selected: string[] = [];
  const created: string[] = [];
  render(<MemoryRouter><SidebarContent {...base} projectListProps={{
    ...base.projectListProps,
    selectedProject: sidebarProjectsFixture[0], selectedSession: session,
    onToggleProject: id => { toggled.push(id); },
    onProjectSelect: project => { selected.push(project!.projectId); },
    onNewSession: project => { created.push(project.projectId); },
  }} /></MemoryRouter>);
  const row = screen.getByRole('button', { name: /Beta Workspace/ });
  fireEvent.click(row);
  fireEvent.click(row);
  assert.deepEqual(toggled, ['project-beta', 'project-beta']);
  assert.deepEqual(selected, []);
  assert.deepEqual(created, []);
  assert.deepEqual(highlighted(), ['tree']);
  const toolbar = row.parentElement!;
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Create new session' }));
  assert.deepEqual(created, ['project-beta']);
});
