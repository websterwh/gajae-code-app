import assert from 'node:assert/strict';
import test from 'node:test';

import { rankFiles } from './fileMentionRanking';

test('filename prefixes and exact matches outrank incidental substring matches', () => {
  const files = [
    ...Array.from({ length: 15 }, (_, i) => ({ name: 'combat.rs', path: 'crates/' + i + '/combat.rs' })),
    { name: 'combat-stats.json', path: 'crates/gamedata/combat-stats.json' },
    { name: 'BATCH.md', path: 'BATCH.md' },
  ];
  for (const query of ['ba', 'bat', 'batch.md']) {
    assert.equal(rankFiles(files, query)[0]?.path, 'BATCH.md');
  }
  assert.equal(rankFiles(files, 'crates/12/combat.rs')[0]?.path, 'crates/12/combat.rs');
  assert.equal(rankFiles(files, 'ba').length, 10);
  assert.deepEqual(rankFiles(files, 'missing'), []);
});
