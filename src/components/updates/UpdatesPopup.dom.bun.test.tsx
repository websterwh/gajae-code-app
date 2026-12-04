import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';

import english from '../../i18n/locales/en/common.json';

import UpdatesPopup from './UpdatesPopup';

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

type Candidate = {
  key: string; kind: 'package' | 'gjc'; manager?: string; name: string; label: string;
  currentVersion: string | null; latestVersion: string;
};
type JobItem = Candidate & { status: 'pending' | 'running' | 'updated' | 'failed'; updatedVersion: string | null; error?: string };
type Job = {
  id: string; status: 'idle' | 'running' | 'done' | 'failed'; startedAt: string | null;
  finishedAt: string | null; items: JobItem[]; restartRequired: boolean;
};

const serena: Candidate = {
  key: 'uv:serena', kind: 'package', manager: 'uv', name: 'serena', label: 'serena',
  currentVersion: '1.2.3', latestVersion: '1.3.0',
};
const gjc: Candidate = {
  key: 'gjc', kind: 'gjc', name: 'gjc', label: 'GJC CLI', currentVersion: 'v0.16.4', latestVersion: 'v0.17.0',
};

function idleJob(): Job {
  return { id: 'idle', status: 'idle', startedAt: null, finishedAt: null, items: [], restartRequired: false };
}

function jobWith(items: JobItem[], status: Job['status'], restartRequired = false): Job {
  return {
    id: 'job-1', status, startedAt: '2026-11-29T00:00:00.000Z',
    finishedAt: status === 'running' ? null : '2026-11-29T00:01:00.000Z', items, restartRequired,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function overview(candidates: Candidate[], job: Job = idleJob()) {
  return { check: { checkedAt: '2026-11-29T00:00:00.000Z', candidates, warnings: [] }, job, restartAvailable: true };
}

const flush = async () => { await act(async () => {}); await act(async () => {}); };

async function mount() {
  const i18n = createInstance();
  await i18n.init({
    lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false },
    resources: { en: { common: english } },
  });
  const view = render(
    <I18nextProvider i18n={i18n}>
      <UpdatesPopup />
    </I18nextProvider>,
  );
  await flush();
  return view;
}

type Installed = { calls: Array<{ url: string; method: string }>; job?: () => Job };

function installFetch(state: { candidates: Candidate[]; job: Job }, extra?: Installed): Installed {
  const installed: Installed = extra ?? { calls: [] };
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    installed.calls.push({ url, method });
    if (url === '/api/updates' && method === 'GET') {
      // A finished run invalidates the check: the applied versions are no
      // longer out of date, exactly like the server's refreshed answer.
      const candidates = state.job.status === 'done' ? [] : state.candidates;
      return json({ success: true, data: overview(candidates, state.job) });
    }
    if (url === '/api/updates/apply' && method === 'POST') {
      state.job = jobWith(state.candidates.map((candidate) => ({
        ...candidate, status: 'pending', updatedVersion: null,
      })), 'running');
      return json({ success: true, data: state.job }, 202);
    }
    if (url === '/api/updates/job' && method === 'GET') {
      return json({ success: true, data: { job: state.job, restartAvailable: true } });
    }
    if (url === '/api/updates/restart' && method === 'POST') {
      return json({ success: true, data: { restarting: true } }, 202);
    }
    return json({}, 404);
  }) as typeof fetch;
  return installed;
}

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement;

test('confirmed updates start automatically and only show a small progress popup', async () => {
  const state = { candidates: [serena, gjc], job: jobWith([serena, gjc].map(item => ({ ...item, status: 'pending', updatedVersion: null })), 'running') };
  const installed = installFetch(state);
  const view = await mount();
  assert.ok(view.container.querySelector('[data-updates-popup="running"]'));
  assert.ok(screen.getByText('Updating'));
  assert.equal(screen.queryByRole('button', { name: 'Update' }), null);
  assert.equal(screen.queryByRole('dialog'), null);
  assert.deepEqual(installed.calls.filter(call => call.method === 'POST'), []);
  act(() => { fireEvent.click(button('Dismiss')); });
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);
  assert.equal(installed.calls.filter(call => call.method === 'POST').length, 0);
});

test('dismiss hides automatic progress while the run keeps going', async () => {
  const state = { candidates: [serena, gjc], job: jobWith([serena, gjc].map(item => ({ ...item, status: 'pending', updatedVersion: null })), 'running') };
  const installed = installFetch(state);
  const view = await mount();

  await flush();

  assert.equal(screen.queryByRole('dialog'), null);
  assert.ok(screen.getAllByText('Updating').length > 0);
  assert.deepEqual(installed.calls.filter((call) => call.method === 'POST'), []);

  act(() => { fireEvent.click(button('Dismiss')); });
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);
  assert.equal(installed.calls.some((call) => /cancel|abort/u.test(call.url)), false, 'dismissing never cancels the run');

  // The dialog's progress poll keeps reading the job after it was closed, and
  // a package-only run leaves nothing for the user to act on.
  state.job = jobWith(
    state.candidates.map((candidate) => ({ ...candidate, status: 'updated', updatedVersion: candidate.latestVersion })),
    'done',
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
  assert.ok(installed.calls.some((call) => call.url === '/api/updates/job'), 'the run is still observed after dismissal');
  assert.equal(view.container.querySelector('[data-updates-popup]'), null, 'a finished package-only run stays closed');
});

test('a finished CLI update brings the notice back as a restart prompt', async () => {
  const state = { candidates: [gjc], job: jobWith([{ ...gjc, status: 'pending', updatedVersion: null }], 'running') };
  const installed = installFetch(state);
  const view = await mount();

  await flush();
  // The user closes the progress dialog while the run is in flight; a restart
  // prompt must still come back once the CLI has actually been replaced.
  act(() => { fireEvent.click(button('Dismiss')); });
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);

  state.job = jobWith([{ ...gjc, status: 'updated', updatedVersion: 'v0.17.0' }], 'done', true);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });

  const card = view.container.querySelector('[data-updates-popup="restart"]');
  assert.ok(card, 'the restart prompt reappears after the run, even if the popup was dismissed earlier');
  assert.ok(screen.getByText('Restart to finish'));
  assert.ok(button('Restart now').className.includes('bg-primary'));
  assert.ok(button('Not now').className.includes('bg-black'));

  act(() => { fireEvent.click(button('Not now')); });
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);
  assert.equal(installed.calls.some((call) => call.url === '/api/updates/restart'), false, 'Later never restarts');
});

test('nothing is shown when everything is current', async () => {
  const state = { candidates: [], job: idleJob() };
  installFetch(state);
  const view = await mount();
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);
  assert.equal(screen.queryByRole('dialog'), null);
});


test('a rejected update displays the server error and never claims completion', async () => {
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input) === '/api/updates/apply' && init?.method === 'POST') {
      return json({ success: false, error: { message: 'Package provisioning is still running; try again when it finishes.' } }, 409);
    }
    return json({ success: true, data: overview([gjc], jobWith([{ ...gjc, status: 'failed', updatedVersion: null, error: 'Previous failure' }], 'failed')) });
  }) as typeof fetch;
  await mount();
  act(() => { fireEvent.click(button('Try again')); });
  await flush();
  assert.ok(screen.getAllByText('Update failed').length > 0);
  assert.ok(screen.getByText('Package provisioning is still running; try again when it finishes.'));
  assert.equal(screen.queryByRole('button', { name: 'Update' }), null);
  assert.equal(screen.queryByText('Everything that was out of date is updated.'), null);
  assert.ok(button('Try again'));
});

test('a busy package check does not advertise a stale update', async () => {
  globalThis.fetch = (async () => json({ success: true, data: {
    ...overview([gjc]),
    check: { ...overview([gjc]).check, busy: true },
  } })) as typeof fetch;
  const view = await mount();
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);
});


test('a package failure stays silent even in a mixed run after the CLI succeeded', async () => {
  const state = { candidates: [], job: jobWith([{ ...serena, status: 'failed', updatedVersion: null, error: 'Registry unavailable' }, { ...gjc, status: 'updated', updatedVersion: gjc.latestVersion }], 'done') };
  installFetch(state);
  const view = await mount();
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);
  assert.equal(screen.queryByText('Registry unavailable'), null);
  assert.equal(screen.queryByText('Everything that was out of date is updated.'), null);
});


test('opening and remounting the UI never starts an update or retries a failure', async () => {
  const state = { candidates: [serena], job: idleJob() };
  const installed = installFetch(state);
  const first = await mount();
  assert.equal(first.container.querySelector('[data-updates-popup]'), null);
  first.unmount();
  await mount();
  assert.deepEqual(installed.calls.filter(call => call.method === 'POST'), []);
});

for (const status of ['running', 'done', 'failed'] as const) test(`package-only ${status} updates have no notification popup`, async () => {
  const state = { candidates: [serena], job: jobWith([{ ...serena, status: status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'updated', updatedVersion: status === 'done' ? serena.latestVersion : null }], status) };
  const installed = installFetch(state);
  const view = await mount();
  assert.equal(view.container.querySelector('[data-updates-popup]'), null);
  assert.deepEqual(installed.calls.filter(call => call.method === 'POST'), [], 'hiding notifications never changes automatic update execution');
});
