import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mergeExpandedSessionPages } from './useProjectsQuery';

test('full ACP inventory cannot resurrect an archived ACP row while preserving expanded native pages', () => {
  const base = { projectId: 'one', fullPath: '/qa', displayName: 'QA' };
  const previous = { ...base, sessions: [{ id: 'native-1', provider: 'gjc' as const }, { id: 'native-2', provider: 'gjc' as const }, { id: 'acp:old', provider: 'acp' as const }] };
  const incoming = { ...base, sessions: [{ id: 'native-1', provider: 'gjc' as const }], sessionMeta: { total: 2, hasMore: true } };
  const merged = mergeExpandedSessionPages([previous], [incoming]);
  assert.deepEqual(merged[0].sessions?.map(row => row.id), ['native-1', 'native-2']);
});
