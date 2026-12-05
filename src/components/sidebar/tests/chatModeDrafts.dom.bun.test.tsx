import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import '../../../i18n/config';
import type { Project } from '../../../types/app';
import SidebarContent from '../view/SidebarContent';
import { makeSidebarT, sidebarContentPropsFixture } from '../view/SidebarContent.testFixture';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });
const chat: Project = { projectId: 'chat', displayName: 'Chat', fullPath: '/workspace/gajae-conversations-v1', conversationMode: 'chat', origin: 'explicit', sessions: [] };

test('entering Chat and New chat open drafts without allocating sessions', async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (input, init = {}) => {
    requests.push(`${init.method ?? 'GET'} ${input}`);
    return Response.json({ data: chat });
  }) as typeof fetch;
  const base = sidebarContentPropsFixture(await makeSidebarT());
  const drafts: string[] = [];
  const sessions: string[] = [];
  render(createElement(MemoryRouter, null, createElement(SidebarContent, { ...base, projectListProps: { ...base.projectListProps,
    onNewSession: project => { drafts.push(project.projectId); },
    onSessionSelect: session => { sessions.push(session.id); },
  } })));
  fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
  await waitFor(() => assert.deepEqual(drafts, ['chat']));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await waitFor(() => assert.equal(drafts.length, 2));
  assert.deepEqual(sessions, []);
  assert.equal(requests.filter(request => request === 'POST /api/providers/chat-workspace').length, 1);
  assert.ok(!requests.some(request => /chat-sessions|worktree-sessions/.test(request)));
});

test('switching modes preserves existing chat and code sessions', async () => {
  const base = sidebarContentPropsFixture(await makeSidebarT());
  const existingChat = { ...chat, sessions: [{ id: 'existing-chat', summary: 'Keep me', __provider: 'gjc' as const }] };
  const opened: string[] = [];
  globalThis.fetch = (async () => Response.json([])) as typeof fetch;
  render(createElement(MemoryRouter, null, createElement(SidebarContent, { ...base, projectListProps: { ...base.projectListProps,
    projects: [...base.projectListProps.projects, existingChat], filteredProjects: [...base.projectListProps.projects, existingChat],
    onSessionSelect: session => { opened.push(session.id); },
  } })));
  fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
  assert.deepEqual(opened, ['existing-chat']);
  fireEvent.click(screen.getByRole('button', { name: 'Code' }));
  assert.equal(screen.getByRole('button', { name: 'Code' }).getAttribute('aria-pressed'), 'true');
});

test('late workspace preparation cannot reopen Chat after switching back to Code', async () => {
  let resolve!: (response: Response) => void;
  globalThis.fetch = (async input => String(input).endsWith('/chat-workspace')
    ? new Promise<Response>(done => { resolve = done; }) : Response.json([])) as typeof fetch;
  const base = sidebarContentPropsFixture(await makeSidebarT());
  const drafts: string[] = [];
  render(createElement(MemoryRouter, null, createElement(SidebarContent, { ...base, projectListProps: { ...base.projectListProps,
    onNewSession: project => { drafts.push(project.projectId); },
  } })));
  fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Code' }));
  resolve(Response.json({ data: chat }));
  await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Code' }).getAttribute('aria-pressed'), 'true'));
  assert.deepEqual(drafts, []);
});


test('returning to Code restores the exact previous session and workspace', async () => {
  const base = sidebarContentPropsFixture(await makeSidebarT());
  const code = { ...base.projectListProps.projects[0], projectId: 'last-code', sessions: [{ id: 'aero', summary: 'AeroWeather', __provider: 'gjc' as const }] };
  const existingChat = { ...chat, sessions: [{ id: 'last-chat', __provider: 'gjc' as const }] };
  const opened: string[] = []; const projectOnly: string[] = [];
  const projects = [...base.projectListProps.projects, code, existingChat];
  globalThis.fetch = (async () => Response.json([])) as typeof fetch;
  const props = { ...base, projectListProps: { ...base.projectListProps, projects, filteredProjects: projects,
    selectedProject: code, selectedSession: code.sessions[0],
    onSessionSelect: (session: { id: string }, projectId: string) => { opened.push(projectId + ':' + session.id); },
    onProjectSelect: (project: Project | null) => { projectOnly.push(project?.projectId ?? 'none'); },
  } };
  const view = render(createElement(MemoryRouter, null, createElement(SidebarContent, props)));
  fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
  view.rerender(createElement(MemoryRouter, null, createElement(SidebarContent, { ...props, projectListProps: { ...props.projectListProps, selectedProject: existingChat, selectedSession: existingChat.sessions[0] } })));
  fireEvent.click(screen.getByRole('button', { name: 'Code' }));
  assert.deepEqual(opened, ['chat:last-chat', 'last-code:aero']);
  assert.deepEqual(projectOnly, [], 'restoring a session must not open a new workspace draft first');
});
