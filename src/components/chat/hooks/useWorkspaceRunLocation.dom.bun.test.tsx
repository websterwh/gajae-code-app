import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, renderHook } from '@testing-library/react';

import { applyUiPreferencePatch } from '../../../hooks/useUiPreferences';

import { useWorkspaceRunLocation } from './useWorkspaceRunLocation';

afterEach(() => { cleanup(); localStorage.clear(); });

test('untouched workspaces follow the global default; explicit choices override it', () => {
  const view = renderHook(({ projectId, defaultWorktree, eligible }) => useWorkspaceRunLocation(projectId, defaultWorktree, eligible), {
    initialProps: { projectId: 'one', defaultWorktree: false, eligible: true },
  });
  assert.equal(view.result.current.useWorktree, false);
  view.rerender({ projectId: 'one', defaultWorktree: true, eligible: true });
  assert.equal(view.result.current.useWorktree, true);
  act(() => view.result.current.setUseWorktree(false));
  view.rerender({ projectId: 'two', defaultWorktree: true, eligible: true });
  assert.equal(view.result.current.useWorktree, true);
  act(() => view.result.current.setUseWorktree(true));
  view.rerender({ projectId: 'one', defaultWorktree: true, eligible: true });
  assert.equal(view.result.current.useWorktree, false);
  view.rerender({ projectId: 'two', defaultWorktree: false, eligible: true });
  assert.equal(view.result.current.useWorktree, true);
});

test('the eligibility guard never loses the saved choice', () => {
  const view = renderHook(({ eligible }) => useWorkspaceRunLocation('repo', false, eligible), { initialProps: { eligible: true } });
  act(() => view.result.current.setUseWorktree(true));
  view.rerender({ eligible: false });
  assert.equal(view.result.current.useWorktree, false);
  act(() => view.result.current.setUseWorktree(false));
  view.rerender({ eligible: true });
  assert.equal(view.result.current.useWorktree, true);
  view.unmount();
  const reopened = renderHook(() => useWorkspaceRunLocation('repo', false, true));
  assert.equal(reopened.result.current.useWorktree, true);
});

test('two mounted draft composers in a workspace see the latest choice', () => {
  const first = renderHook(() => useWorkspaceRunLocation('one', true, true));
  const second = renderHook(() => useWorkspaceRunLocation('one', true, true));
  act(() => first.result.current.setUseWorktree(false));
  assert.equal(second.result.current.useWorktree, false);
  act(() => second.result.current.setUseWorktree(true));
  assert.equal(first.result.current.useWorktree, true);
});

test('a changed synced default supersedes remembered choices; an unchanged one keeps them', () => {
  const view = renderHook(({ fallback }) => useWorkspaceRunLocation('synced', fallback, true), { initialProps: { fallback: true } });
  act(() => view.result.current.setUseWorktree(false));
  act(() => applyUiPreferencePatch({ defaultUseWorktree: true, voiceEnabled: true }));
  assert.equal(view.result.current.useWorktree, false);
  act(() => applyUiPreferencePatch({ defaultUseWorktree: false }));
  act(() => view.result.current.setUseWorktree(false));
  act(() => applyUiPreferencePatch({ defaultUseWorktree: true }));
  view.rerender({ fallback: true });
  assert.equal(view.result.current.useWorktree, true);
});
