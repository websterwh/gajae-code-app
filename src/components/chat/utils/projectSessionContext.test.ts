import assert from 'node:assert/strict';
import test from 'node:test';

import { projectSessionContext } from './projectSessionContext';

const catalog = {
  DEFAULT: 'default',
  OPTIONS: [{ value: 'default', label: 'Default', roles: { default: 'p/large' } }],
  MODELS: [{ value: 'p/large', label: 'Large', contextWindow: 200_000 }, { value: 'p/small', label: 'Small', contextWindow: 40_000 }],
};
const reported = { modelId: 'p/large', contextTokens: 80_000, contextWindow: 200_000, contextPercent: 40, contextSource: 'exact' };

test('a reopened conversation previews the chosen window without sending a turn', () => {
  const input = { reported: null, catalog, preview: 80_000, running: false, fresh: false };
  assert.equal(projectSessionContext({ ...input, selection: 'default' })?.contextPercent, 40);
  assert.equal(projectSessionContext({ ...input, selection: 'p/small' })?.contextPercent, 200);
  assert.equal(projectSessionContext({ ...input, selection: 'p/small' })?.contextSource, 'preview');
  assert.equal(projectSessionContext({ ...input, selection: 'unknown/auto' }), null);
});

test('a model switch does not change live telemetry or invent a context limit', () => {
  const input = { reported, catalog, preview: 80_000, fresh: false };
  assert.equal(projectSessionContext({ ...input, selection: 'p/small', running: true }), reported);
  assert.equal(projectSessionContext({ ...input, selection: 'default', running: false }), reported);
  assert.equal(projectSessionContext({ ...input, selection: 'unknown/auto', running: false })?.contextWindow, undefined);
});