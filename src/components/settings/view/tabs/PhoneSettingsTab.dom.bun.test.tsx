import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';

import english from '../../../../i18n/locales/en/settings.json';
import SettingsSidebar from '../SettingsSidebar';

import PhoneSettingsTab from './PhoneSettingsTab';

const i18n = createInstance();
await i18n.init({ lng: 'en', resources: { en: { settings: english } }, interpolation: { escapeValue: false } });
const copy = english.phone;
const scope = window as unknown as Window & { GajaeMobile?: unknown; happyDOM: { setURL: (url: string) => void } };
const originalUrl = window.location.href;
let status: { active: boolean; available: boolean; shell?: keyof typeof copy.adbState };
let updateStatus: {
  version: string;
  state: string;
  progress: number;
  error: string | null;
  shizukuReady: boolean;
  method: 'shizuku' | 'system';
  latest: { version: string; tag: string; name: string; notes: string; publishedAt: string; apkName: string; apkSize: number } | null;
} | null;
let ops: string[];
let failures: Record<string, string>;
let tunnel: { running: boolean; host: string; listenPort: number | null };
let tunnelError: string | null;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  status = { active: false, available: true };
  updateStatus = null;
  ops = [];
  failures = {};
  tunnel = { running: false, host: '127.0.0.1', listenPort: null };
  tunnelError = null;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (tunnelError && init?.method !== 'GET') return Response.json({ error: tunnelError }, { status: 400 });
    if (init?.method === 'POST') tunnel = { ...tunnel, running: true, listenPort: 41951 };
    if (init?.method === 'DELETE') tunnel = { ...tunnel, running: false, listenPort: null };
    return Response.json(tunnel);
  }) as typeof fetch;
  scope.happyDOM.setURL('https://gajae.example/');
  let listener: (event: { data: string }) => void = () => {};
  scope.GajaeMobile = {
    addEventListener: (_type: string, next: typeof listener) => { listener = next; },
    postMessage: (raw: string) => {
      const { id, op } = JSON.parse(raw) as { id: number; op: string };
      ops.push(op);
      const failure = failures[op];
      if (!failure && op === 'phone.start') status = { ...status, active: true };
      if (!failure && op === 'phone.stop') status = { ...status, active: false };
      if (!failure && op === 'phone.enable') status = { ...status, available: true };
      if (op === 'phone.shell') status = { ...status, shell: 'ready' };
      if (!failure && op === 'update.check' && updateStatus) {
        updateStatus = {
          ...updateStatus,
          state: 'available',
          latest: {
            version: '0.5.0',
            tag: 'mobile-v0.5.0',
            name: 'Gajae 0.5.0',
            notes: 'notes',
            publishedAt: '2026-12-28T06:00:00Z',
            apkName: 'gajae-mobile-0.5.0-android-arm64.apk',
            apkSize: 1024,
          },
        };
      }
      if (!failure && op === 'update.install' && updateStatus) {
        updateStatus = { ...updateStatus, state: 'installing' };
      }
      const value = op === 'phone.status'
        ? status
        : op === 'update.status' || op === 'update.check' || op === 'update.install'
          ? updateStatus
          : null;
      const answer = failure || (op === 'update.status' && updateStatus === null)
        ? { id, error: failure ?? 'Unknown request.' }
        : { id, value };
      queueMicrotask(() => listener({ data: JSON.stringify(answer) }));
    },
  };
});
afterEach(() => {
  cleanup();
  delete scope.GajaeMobile;
  globalThis.fetch = originalFetch;
  scope.happyDOM.setURL(originalUrl);
});

const mount = async () => {
  await act(async () => { render(<I18nextProvider i18n={i18n}><PhoneSettingsTab /></I18nextProvider>); });
  return screen.getByRole('switch', { name: copy.toggle }) as HTMLButtonElement;
};
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

test('the Phone section is offered first and only inside the Android app', () => {
  const sidebar = <I18nextProvider i18n={i18n}><SettingsSidebar activeTab="appearance" onChange={() => {}} /></I18nextProvider>;
  const { container } = render(sidebar);
  const phoneButtons = screen.getAllByRole('button', { name: english.mainTabs.phone });
  assert.equal(phoneButtons.length, 2);
  const desktopButtons = container.querySelectorAll('aside nav button');
  const mobileButtons = container.querySelectorAll('.md\\:hidden button');
  assert.equal(desktopButtons[0]?.textContent, english.mainTabs.phone);
  assert.equal(mobileButtons[0]?.textContent, english.mainTabs.phone);
  cleanup();
  delete scope.GajaeMobile;
  render(sidebar);
  assert.equal(screen.queryAllByRole('button', { name: english.mainTabs.phone }).length, 0);
});

test('the switch starts and stops phone control and the server button opens the connect screen', async () => {
  const toggle = await mount();
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  await act(async () => { fireEvent.click(toggle); });
  await waitFor(() => assert.equal(toggle.getAttribute('aria-checked'), 'true'));
  await act(async () => { fireEvent.click(toggle); });
  await waitFor(() => assert.equal(toggle.getAttribute('aria-checked'), 'false'));
  await click(copy.changeAction);
  assert.deepEqual(ops, ['phone.status', 'update.status', 'phone.start', 'phone.status', 'update.status', 'phone.stop', 'phone.status', 'update.status', 'server.change']);
  for (const line of [copy.sessions, copy.privacy, copy.approval, copy.stop]) assert.ok(screen.getByText(line));
  assert.equal(screen.queryByText(copy.http), null);
});

test('missing accessibility access opens Android settings when toggled or pressed and is rechecked on return', async () => {
  status.available = false;
  const toggle = await mount();
  assert.equal(toggle.disabled, false);
  await act(async () => { fireEvent.click(toggle); });
  assert.equal(ops.at(-1), 'phone.accessibility');
  await click(copy.accessibilityAction);
  assert.equal(ops.at(-1), 'phone.accessibility');
  status = { active: false, available: true };
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: copy.accessibilityAction }), null));
  assert.equal(toggle.disabled, false);
});

test('Shizuku can be set up and then turns on accessibility access', async () => {
  status = { active: false, available: false, shell: 'denied' };
  const toggle = await mount();
  assert.ok(screen.getByText(copy.adbState.denied));
  assert.equal(screen.queryByRole('button', { name: copy.accessibilityShell }), null);
  await click(copy.adbAction.denied);
  assert.ok(await screen.findByText(copy.adbState.ready));
  await act(async () => { fireEvent.click(toggle); });
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: copy.accessibilityAction }), null));
  await waitFor(() => assert.equal(toggle.getAttribute('aria-checked'), 'true'));
  assert.equal(toggle.disabled, false);
  assert.deepEqual(ops, ['phone.status', 'update.status', 'phone.shell', 'phone.status', 'update.status', 'phone.enable', 'phone.start', 'phone.status', 'update.status']);
});

test('a refused Shizuku enable does not start phone control and shows the reason', async () => {
  status = { active: false, available: false, shell: 'ready' };
  failures['phone.enable'] = 'shizuku-failed';
  const toggle = await mount();
  await act(async () => { fireEvent.click(toggle); });
  await waitFor(() => assert.match(screen.getByRole('alert').textContent!, /shizuku-failed/u));
  assert.equal(ops.includes('phone.start'), false);
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(toggle.disabled, false);
});

test('an app without ADB support does not mention it', async () => {
  await mount();
  assert.equal(screen.queryByText(copy.adb), null);
});

test('running phone control can be stopped even after accessibility access is lost', async () => {
  status = { active: true, available: false };
  const toggle = await mount();
  assert.equal(toggle.disabled, false);
  await act(async () => { fireEvent.click(toggle); });
  assert.ok(ops.includes('phone.stop'));
});

test('a refused start keeps the switch off and shows the reason', async () => {
  failures['phone.start'] = 'overlay-denied';
  const toggle = await mount();
  await act(async () => { fireEvent.click(toggle); });
  await waitFor(() => assert.match(screen.getByRole('alert').textContent!, /overlay-denied/u));
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(toggle.disabled, false);
});

test('a failed status check recovers when the page becomes visible again', async () => {
  failures['phone.status'] = 'service starting';
  const toggle = await mount();
  assert.match(screen.getByRole('alert').textContent!, /service starting/u);
  assert.equal(toggle.disabled, true);
  failures = {};
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await waitFor(() => assert.equal(screen.queryByRole('alert'), null));
  assert.equal(toggle.disabled, false);
});

test('an older app is told to update', async () => {
  failures['phone.status'] = 'Unknown request.';
  const toggle = await mount();
  assert.equal(screen.getByRole('alert').textContent, copy.outdated);
  assert.equal(toggle.disabled, true);
  assert.equal((screen.getByRole('button', { name: copy.changeAction }) as HTMLButtonElement).disabled, true);
});

test('an HTTP server shows a warning without blocking control', async () => {
  scope.happyDOM.setURL('http://192.168.1.5:3001/');
  const toggle = await mount();
  assert.equal(screen.getByRole('note').textContent, copy.http);
  assert.equal(toggle.disabled, false);
});

test('the ADB tunnel starts, shows the command to connect, and stops', async () => {
  await mount();
  const toggle = screen.getByRole('switch', { name: copy.tunnel.title });
  await act(async () => { fireEvent.click(toggle); });
  assert.ok(await screen.findByText('adb connect 127.0.0.1:41951'));
  assert.equal(toggle.getAttribute('aria-checked'), 'true');
  await act(async () => { fireEvent.click(toggle); });
  await waitFor(() => assert.equal(screen.queryByText(/adb connect/u), null));
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
});

test('a tunnel that cannot start says why and stays off', async () => {
  tunnelError = 'port in use';
  await mount();
  const toggle = screen.getByRole('switch', { name: copy.tunnel.title });
  await act(async () => { fireEvent.click(toggle); });
  assert.match((await screen.findByRole('alert')).textContent!, /port in use/u);
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
});

test('app updates check and prefer Shizuku when ready', async () => {
  updateStatus = {
    version: '0.4.0',
    state: 'idle',
    progress: 0,
    error: null,
    shizukuReady: true,
    method: 'shizuku',
    latest: null,
  };
  await mount();
  assert.ok(screen.getByText('Installed version 0.4.0'));
  await click(copy.update.check);
  assert.ok(await screen.findByText(/Version 0\.5\.0 is available\./u));
  await click(copy.update.installShizuku);
  assert.ok(ops.includes('update.install'));
});

test('every locale has the complete phone copy', () => {
  for (const locale of ['en', 'ko', 'de', 'fr', 'it', 'ja', 'ru', 'tr', 'zh-CN', 'zh-TW']) {
    const file = new URL(`../../../../i18n/locales/${locale}/settings.json`, import.meta.url);
    const translated = JSON.parse(readFileSync(file, 'utf8')) as typeof english;
    assert.ok(translated.mainTabs.phone, locale);
    assert.deepEqual(Object.keys(translated.phone), Object.keys(copy), locale);
    assert.ok(Object.values(translated.phone).every(Boolean), locale);
    assert.deepEqual(Object.keys(translated.phone.adbState), Object.keys(copy.adbState), locale);
    assert.deepEqual(Object.keys(translated.phone.adbAction), Object.keys(copy.adbAction), locale);
    assert.deepEqual(Object.keys(translated.phone.update), Object.keys(copy.update), locale);
    assert.ok(Object.values(translated.phone.update).every(Boolean), locale);
    assert.match(translated.phone.failed, /\{\{reason\}\}/u, locale);
  }
});
