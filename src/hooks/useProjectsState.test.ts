import assert from 'node:assert/strict';
import test from 'node:test';

import type { Project } from '../types/app';

import { projectsHaveChanges, readProjectsResponse, reconcileSelectedProject } from './useProjectsState';

const autoProject: Project = {
  projectId: 'project-1',
  path: '/workspace/project',
  fullPath: '/workspace/project',
  displayName: 'project',
  origin: 'auto',
  isStarred: false,
  sessions: [],
  sessionMeta: { hasMore: false, total: 0 },
};

test('projectsHaveChanges detects a user-visible origin promotion', () => {
  assert.equal(projectsHaveChanges(
    [autoProject],
    [{ ...autoProject, origin: 'explicit' }],
  ), true);
});

test('projectsHaveChanges detects a registration timestamp change even with unchanged sessions', () => {
  assert.equal(projectsHaveChanges(
    [{ ...autoProject, createdAt: '2020-01-01T00:00:00.000Z' }],
    [{ ...autoProject, createdAt: '2026-11-29T16:00:00.000Z' }],
  ), true);
});

test('projectsHaveChanges keeps identical project snapshots stable', () => {
  assert.equal(projectsHaveChanges([autoProject], [{ ...autoProject }]), false);
});

test('readProjectsResponse returns the array from an ok response', async () => {
  const response = new Response(JSON.stringify([autoProject]), { status: 200 });

  const projects = await readProjectsResponse(response, 'fetching');

  assert.ok(projects);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].projectId, 'project-1');
});

test('readProjectsResponse degrades a 401 error payload to null instead of crashing', async () => {
  // Regression: an unauthorized `{"error":"Unauthorized"}` payload used to be
  // cast to Project[] and fed into the merge, throwing "projects is not
  // iterable" inside a React state updater and blanking the whole app.
  const response = new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });

  assert.equal(await readProjectsResponse(response, 'fetching'), null);
});

test('readProjectsResponse rejects ok responses whose body is not an array', async () => {
  const objectBody = new Response(JSON.stringify({ error: 'oops' }), { status: 200 });
  const invalidJson = new Response('not json', { status: 200 });

  assert.equal(await readProjectsResponse(objectBody, 'refreshing'), null);
  assert.equal(await readProjectsResponse(invalidJson, 'refreshing'), null);
});

test('reconcileSelectedProject applies refreshed display metadata to the active project', () => {
  const renamedProject = { ...autoProject, displayName: 'Renamed project' };

  const reconciled = reconcileSelectedProject(autoProject, [renamedProject]);

  assert.equal(reconciled?.displayName, 'Renamed project');
});

test('reconcileSelectedProject preserves expanded session pages during metadata refresh', () => {
  const loadedProject: Project = {
    ...autoProject,
    sessions: [
      { id: 'session-1', summary: 'First' },
      { id: 'session-2', summary: 'Second' },
    ],
    sessionMeta: { hasMore: false, total: 2 },
  };
  const renamedProject: Project = {
    ...autoProject,
    displayName: 'Renamed project',
    sessions: [{ id: 'session-1', summary: 'First' }],
    sessionMeta: { hasMore: true, total: 2 },
  };

  const reconciled = reconcileSelectedProject(loadedProject, [renamedProject]);

  assert.equal(reconciled?.displayName, 'Renamed project');
  assert.deepEqual(reconciled?.sessions?.map((session) => session.id), ['session-1', 'session-2']);
});


test('an expanded workspace does not retain a session moved into another workspace', () => {
  const selected: Project = { ...autoProject, sessions: [{ id: 'moved' }, { id: 'kept' }], sessionMeta: { total: 2, hasMore: false } };
  const incoming: Project[] = [
    { ...autoProject, sessions: [{ id: 'kept' }], sessionMeta: { total: 1, hasMore: false } },
    { ...autoProject, projectId: 'target', fullPath: '/target', sessions: [{ id: 'moved' }] },
  ];
  assert.deepEqual(reconcileSelectedProject(selected, incoming)?.sessions?.map(session => session.id), ['kept']);
});
