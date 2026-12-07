import assert from 'node:assert/strict';
import test from 'node:test';

import { isReviewedEventChange } from './sdk-event-compat.mjs';

const plain = '{ type : "auto_compaction_end" ; aborted : boolean ; errorMessage ? : string ; skipped ? : boolean ; }';
const diagnostic = plain.replace('errorMessage ? : string ;', 'errorMessage ? : string ; publicationError ? : unknown ;');
const allowed = (a, b) => isReviewedEventChange('AgentSessionEvent', 'auto_compaction_end', a, b);

test('the exact reviewed diagnostic can appear or disappear on future SDK versions', () => {
  assert.equal(allowed(plain, diagnostic), true);
  assert.equal(allowed(diagnostic, plain), true);
});

test('unreviewed event changes still block publication', () => {
  assert.equal(allowed(plain, diagnostic.replace('aborted : boolean', 'aborted : string')), false);
  assert.equal(allowed(plain, diagnostic.replace('publicationError ? : unknown', 'publicationError : unknown')), false);
  assert.equal(allowed(plain, diagnostic.replace('publicationError ? : unknown', 'publicationError ? : string')), false);
  assert.equal(allowed(plain, plain.replace('skipped ? : boolean ;', '')), false);
  assert.equal(allowed(plain, undefined), false);
  assert.equal(allowed(plain, plain), false);
  assert.equal(isReviewedEventChange('AgentEvent', 'auto_compaction_end', plain, diagnostic), false);
  assert.equal(isReviewedEventChange('AgentSessionEvent', 'auto_retry_end', plain, diagnostic), false);
});
