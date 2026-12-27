import assert from 'node:assert/strict';
import test from 'node:test';

import type { Project } from '../../../types/app';

import { mergeMoveSuggestions, moveArgument, moveFolderListing } from './useMoveFolderSuggestions';

test('only a /move line with an optional, single-line argument suggests folders', () => {
  assert.equal(moveArgument('/move'), '');
  assert.equal(moveArgument('/move /workspace/app'), '/workspace/app');
  assert.equal(moveArgument('/move  ~/proj'), '~/proj');
  assert.equal(moveArgument('/moved'), null);
  assert.equal(moveArgument('/move a\nb'), null);
  assert.equal(moveArgument('hello /move /tmp'), null);
});

test('a bare name lists the session folder and filters by that name', () => {
  assert.deepEqual(moveFolderListing('torr', '/workspace/temp'), { directory: '/workspace/temp', prefix: 'torr' });
  assert.deepEqual(moveFolderListing('', '/workspace/temp'), { directory: '/workspace/temp', prefix: '' });
});

test('a partial path lists its parent and filters by the last segment', () => {
  assert.deepEqual(moveFolderListing('/workspace/ga', '/workspace/temp'), { directory: '/workspace', prefix: 'ga' });
  assert.deepEqual(moveFolderListing('/workspace/gajae-code/ap', null), { directory: '/workspace/gajae-code', prefix: 'ap' });
  assert.deepEqual(moveFolderListing('sub/di', '/workspace/temp'), { directory: '/workspace/temp/sub', prefix: 'di' });
});

test('a home-relative path is passed to the endpoint, which expands it', () => {
  assert.deepEqual(moveFolderListing('~/proj', '/workspace/temp'), { directory: '~', prefix: 'proj' });
  assert.deepEqual(moveFolderListing('~/a/b', '/workspace/temp'), { directory: '~/a', prefix: 'b' });
});


test('directory separators and parent segments browse inside the chosen folder', () => {
  assert.deepEqual(moveFolderListing('/workspace/', '/workspace/temp'), { directory: '/workspace/', prefix: '' });
  assert.deepEqual(moveFolderListing('/', '/workspace/temp'), { directory: '/', prefix: '' });
  assert.deepEqual(moveFolderListing('..', '/workspace/temp'), { directory: '/workspace/temp/..', prefix: '' });
  assert.deepEqual(moveFolderListing('../', '/workspace/temp'), { directory: '/workspace/temp/../', prefix: '' });
  assert.deepEqual(moveFolderListing('../other', '/workspace/temp'), { directory: '/workspace/temp/..', prefix: 'other' });
});

test('mergeMoveSuggestions includes all sidebar workspaces and more than 12 directories', () => {
  const workspaces: Project[] = [
    { projectId: 'chat', fullPath: '/tmp/chat', displayName: 'Chat', conversationMode: 'chat' },
    { projectId: 'current', fullPath: '/workspace/current', displayName: 'Current', origin: 'explicit' },
    { projectId: 'app', fullPath: '/Users/me/app', displayName: 'app', origin: 'explicit' },
  ];
  const dirs = Array.from({ length: 15 }, (_, index) => ({
    name: `dir-${String(index + 1).padStart(2, '0')}`,
    path: `/workspace/current/dir-${String(index + 1).padStart(2, '0')}`,
  }));
  const suggestions = mergeMoveSuggestions('', '/workspace/current', [{ name: '..', path: '/workspace' }, ...dirs], workspaces);
  assert.equal(suggestions[0]?.name, '..');
  assert.equal(suggestions[1]?.path, '/Users/me/app');
  assert.ok(!suggestions.some((entry) => entry.path === '/tmp/chat'));
  assert.ok(!suggestions.some((entry) => entry.path === '/workspace/current'));
  assert.equal(suggestions.length, 17);
});

test('mergeMoveSuggestions matches workspaces by bare name and keeps explicit paths directory-only', () => {
  const workspaces: Project[] = [
    { projectId: 'app', fullPath: '/Users/me/code/app', displayName: 'app', origin: 'explicit' },
    { projectId: 'other', fullPath: '/Users/me/code/other', displayName: 'other', origin: 'explicit' },
  ];
  const bare = mergeMoveSuggestions('app', '/workspace/current', [], workspaces);
  assert.deepEqual(bare, [{ name: 'app', path: '/Users/me/code/app' }]);

  const explicit = mergeMoveSuggestions('/Users/me/a', '/workspace/current', [{ name: 'alpha', path: '/Users/me/alpha' }], workspaces);
  assert.deepEqual(explicit, [{ name: 'alpha', path: '/Users/me/alpha' }]);
});
