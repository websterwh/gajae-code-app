import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';

import { useFileMentions } from './useFileMentions';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

function useProbe() {
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const files = useFileMentions({
    selectedProject: { projectId: 'qa', fullPath: '/mnt/cache', displayName: 'QA' },
    input, setInput, textareaRef,
  });
  return { input, setInput, files };
}

test('bare absolute paths list actual directories and files, with folder drilldown', async () => {
  const browsed: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/browse-filesystem') {
      const path = url.searchParams.get('path') ?? '';
      browsed.push(path);
      if (path === '/mnt/cache/') return Response.json({
        suggestions: [
          { name: 'projects', path: '/mnt/cache/projects', type: 'directory' },
          { name: 'readme.txt', path: '/mnt/cache/readme.txt', type: 'file' },
        ],
      });
      if (path === '/mnt/cache/projects/') return Response.json({
        suggestions: [{ name: 'source.ts', path: '/mnt/cache/projects/source.ts', type: 'file' }],
      });
    }
    throw new Error('Unexpected fetch: ' + url);
  }) as typeof fetch;
  const view = renderHook(useProbe);
  act(() => {
    view.result.current.setInput('/mnt/cache/');
    view.result.current.files.setCursorPosition('/mnt/cache/'.length);
  });
  await waitFor(() => assert.equal(view.result.current.files.filteredFiles.length, 2));
  assert.deepEqual(browsed, ['/mnt/cache/']);
  const folder = view.result.current.files.filteredFiles.find(file => file.type === 'directory');
  assert.ok(folder);
  act(() => { view.result.current.files.selectFile(folder); });
  assert.equal(view.result.current.input, '/mnt/cache/projects/');
  await waitFor(() => assert.equal(view.result.current.files.filteredFiles[0]?.path, '/mnt/cache/projects/source.ts'));
  assert.deepEqual(browsed, ['/mnt/cache/', '/mnt/cache/projects/']);
  act(() => { view.result.current.files.selectFile(view.result.current.files.filteredFiles[0]); });
  assert.equal(view.result.current.input, '/mnt/cache/projects/source.ts ');
});

test('the existing @ picker still uses the project-aware mention endpoint', async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    requests.push(url.pathname);
    if (url.pathname.includes('/files')) return Response.json({
      files: [{ name: 'README.md', path: 'README.md' }],
    });
    throw new Error('Unexpected fetch: ' + url);
  }) as typeof fetch;
  const view = renderHook(useProbe);
  act(() => {
    view.result.current.setInput('@read');
    view.result.current.files.setCursorPosition('@read'.length);
  });
  await waitFor(() => assert.equal(view.result.current.files.filteredFiles[0]?.name, 'README.md'));
  assert.ok(requests.some(path => path.endsWith('/files')));
  assert.equal(requests.some(path => path === '/api/browse-filesystem'), false);
  act(() => { view.result.current.files.selectFile(view.result.current.files.filteredFiles[0]); });
  assert.equal(view.result.current.input, 'README.md ');
});
