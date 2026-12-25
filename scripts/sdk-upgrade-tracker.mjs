#!/usr/bin/env node
// One tracking issue per SDK release whose reviewed patch no longer replays.
// Scheduled runs skip that release until a replay input changes; every other
// failure (network, npm, application tests) stays red and is retried.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LABEL = 'sdk-upgrade-blocked';

/** Everything that decides whether a given published SDK replays. */
export const REPLAY_INPUTS = [
  '.github/workflows/sdk-upgrade.yml',
  'patches/gjc-sdk-lifecycle',
  'scripts/apply-sdk-lifecycle-patch.mjs',
  'scripts/rebase-sdk-lifecycle.mjs',
  'scripts/sdk-event-compat.mjs',
  'scripts/sdk-event-surface.mjs',
  'shared/sdkLifecyclePolicy.json',
];

const MARKER = /<!-- sdk-upgrade-blocked version=(\d+\.\d+\.\d+) inputs=([a-f0-9]{64}) -->/u;

export function replayKey(root) {
  const tree = execFileSync('git', ['ls-tree', 'HEAD', '--', ...REPLAY_INPUTS], { cwd: root, encoding: 'utf8' });
  const found = tree.trim().split('\n').length;
  if (found !== REPLAY_INPUTS.length) throw new Error('Expected ' + REPLAY_INPUTS.length + ' replay inputs, found ' + found + '.');
  return createHash('sha256').update(tree).digest('hex');
}

function compareVersions(left, right) {
  const [a, b] = [left, right].map(version => version.split('.').map(Number));
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function trackedReleases(issues) {
  return issues.flatMap(issue => {
    const marker = MARKER.exec(issue.body ?? '');
    return marker && !issue.pull_request ? [{ number: issue.number, version: marker[1], inputs: marker[2] }] : [];
  });
}

export function isKnownBlocked(issues, version, inputs) {
  return trackedReleases(issues).some(issue => issue.version === version && issue.inputs === inputs);
}

export function issueContent({ version, current, inputs, report, runUrl }) {
  // The report is program output: keep it bounded and inside its code fence.
  const output = report.replaceAll('```', "'''").slice(0, 20_000).trim();
  return {
    title: 'GJC SDK ' + version + ' needs a reviewed patch port',
    body: [
      'The app stays on GJC SDK ' + current + '. SDK ' + version + ' changed code that the reviewed lifecycle patch edits.',
      '```\n' + output + '\n```',
      'Add `patches/gjc-sdk-lifecycle/ports/' + current + '-' + version + '.json` as described in `docs/SDK-AUTO-UPGRADE.md`. '
        + 'Scheduled runs skip this release until the patch or the upgrade scripts change, and this issue closes once the app has moved past it.',
      'Latest attempt: ' + runUrl,
      '<!-- sdk-upgrade-blocked version=' + version + ' inputs=' + inputs + ' -->',
    ].join('\n\n'),
  };
}

/** Issue changes for one finished run. `blocked` is absent when nothing failed to replay. */
export function planIssueChanges({ issues, current, blocked }) {
  const tracked = trackedReleases(issues);
  const existing = blocked && tracked.find(issue => issue.version === blocked.version);
  const close = tracked
    .filter(issue => issue !== existing && (blocked || compareVersions(issue.version, current) <= 0))
    .map(issue => issue.number);
  return { close, ...(blocked ? { write: { number: existing?.number, ...issueContent({ ...blocked, current }) } } : {}) };
}

function githubApi({ GITHUB_API_URL = 'https://api.github.com', GITHUB_REPOSITORY, GH_TOKEN }) {
  if (!GITHUB_REPOSITORY || !GH_TOKEN) throw new Error('GITHUB_REPOSITORY and GH_TOKEN are required.');
  return async (method, route, body) => {
    const response = await fetch(GITHUB_API_URL + '/repos/' + GITHUB_REPOSITORY + route, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: 'Bearer ' + GH_TOKEN, 'user-agent': 'gajae-sdk-upgrade' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const error = new Error(method + ' ' + route + ': HTTP ' + response.status + ' ' + (await response.text()).slice(0, 300));
      error.status = response.status;
      throw error;
    }
    return response.json();
  };
}

const openIssues = api => api('GET', '/issues?state=open&per_page=100&labels=' + LABEL);

export async function applyIssueChanges(api, plan) {
  for (const number of plan.close) await api('PATCH', '/issues/' + number, { state: 'closed' });
  if (!plan.write) return;
  const { number, title, body } = plan.write;
  if (number) {
    await api('PATCH', '/issues/' + number, { title, body });
    return;
  }
  await api('POST', '/labels', { name: LABEL, color: 'd73a4a', description: 'A GJC SDK release needs a reviewed patch port' })
    .catch(error => { if (error.status !== 422) throw error; }); // The label already exists.
  await api('POST', '/issues', { title, body, labels: [LABEL] });
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const [command] = process.argv.slice(2);
  const api = githubApi(process.env);
  const inputs = replayKey(root);
  if (command === 'check') {
    const version = process.env.SDK_VERSION;
    const known = isKnownBlocked(await openIssues(api), version, inputs);
    await fs.appendFile(process.env.GITHUB_OUTPUT, 'known=' + known + '\n');
    console.log(known ? 'SDK ' + version + ' is already tracked and no replay input has changed.' : 'SDK ' + version + ' has not been tried with these inputs.');
    return;
  }
  if (command === 'sync') {
    const { dependencies } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    const { BLOCKED_VERSION, REPLAY_REPORT = '', RUN_URL } = process.env;
    const plan = planIssueChanges({
      issues: await openIssues(api),
      current: dependencies['@gajae-code/coding-agent'],
      ...(BLOCKED_VERSION ? { blocked: { version: BLOCKED_VERSION, inputs, report: REPLAY_REPORT, runUrl: RUN_URL } } : {}),
    });
    await applyIssueChanges(api, plan);
    console.log('Closed ' + plan.close.length + ' tracking issue(s)' + (plan.write ? '; recorded SDK ' + BLOCKED_VERSION + '.' : '.'));
    return;
  }
  throw new Error('Expected check or sync.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
