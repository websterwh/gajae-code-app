import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyIssueChanges, isKnownBlocked, issueContent, LABEL, planIssueChanges, replayKey } from './sdk-upgrade-tracker.mjs';

const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const blocked = (version, inputs = OLD) => ({ version, inputs, report: 'BLOCKED host.ts: edit 6', runUrl: 'https://example.test/run' });
const issue = (number, version, inputs) => ({ number, ...issueContent({ ...blocked(version, inputs), current: '0.23.4' }) });

test('a release is skipped only for the same version and the same replay inputs', () => {
  const issues = [issue(7, '0.24.0', OLD)];
  assert.equal(isKnownBlocked(issues, '0.24.0', OLD), true);
  assert.equal(isKnownBlocked(issues, '0.24.0', NEW), false);
  assert.equal(isKnownBlocked(issues, '0.24.1', OLD), false);
  assert.equal(isKnownBlocked([{ number: 8, body: null }, { ...issue(9, '0.24.0', OLD), pull_request: {} }], '0.24.0', OLD), false);
});

test('repeated failures update one issue, and a newer release replaces the older one', () => {
  const issues = [issue(7, '0.24.0', OLD)];
  const repeat = planIssueChanges({ issues, current: '0.23.4', blocked: blocked('0.24.0', NEW) });
  assert.deepEqual(repeat.close, []);
  assert.equal(repeat.write.number, 7);
  assert.equal(isKnownBlocked([repeat.write], '0.24.0', NEW), true);
  const newer = planIssueChanges({ issues, current: '0.23.4', blocked: blocked('0.25.0') });
  assert.deepEqual(newer.close, [7]);
  assert.equal(newer.write.number, undefined);
});

test('an issue closes when the app reaches its release, and not before', () => {
  const issues = [issue(7, '0.24.0', OLD)];
  assert.deepEqual(planIssueChanges({ issues, current: '0.23.10' }), { close: [] });
  assert.deepEqual(planIssueChanges({ issues, current: '0.24.0' }), { close: [7] });
  assert.deepEqual(planIssueChanges({ issues, current: '0.100.0' }), { close: [7] });
});

test('reports stay fenced and bounded', () => {
  const { body } = issueContent({ ...blocked('0.24.0'), current: '0.23.4', report: '```\n@everyone\n' + 'x'.repeat(100_000) });
  assert.equal(body.match(/```/gu).length, 2);
  assert.ok(body.length < 25_000);
});

test('creating an issue tolerates an existing label but no other API failure', async () => {
  const plan = planIssueChanges({ issues: [], current: '0.23.4', blocked: blocked('0.24.0') });
  const calls = [];
  const api = status => async (method, route, body) => {
    calls.push([method, route, body.labels]);
    if (route === '/labels') throw Object.assign(new Error('label'), { status });
  };
  await applyIssueChanges(api(422), plan);
  assert.deepEqual(calls.at(-1), ['POST', '/issues', [LABEL]]);
  await assert.rejects(applyIssueChanges(api(403), plan), /label/u);
});

test('every replay input is tracked in Git', () => {
  assert.match(replayKey(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')), /^[a-f0-9]{64}$/u);
});
