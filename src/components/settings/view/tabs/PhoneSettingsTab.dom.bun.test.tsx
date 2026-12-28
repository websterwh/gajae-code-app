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
let ops: string[];
let failures: Record<string, string>;

beforeEach(() => {
  status = { active: false, available: true };
  ops = [];
  failures = {};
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
      if (op === 'phone.enable') status = { ...status, available: true };
      if (op === 'phone.shell') status = { ...status, shell: 'ready' };
      const answer = failure ? { id, error: failure } : { id, value: op === 'phone.status' ? status : null };
      queueMicrotask(() => listener({ data: JSON.stringify(answer) }));
    },
  };
});
afterEach(() => {
  cleanup();
  delete scope.GajaeMobile;
  scope.happyDOM.setURL(originalUrl);
});

const mount = async () => {
  await act(async () => { render(<I18nextProvider i18n={i18n}><PhoneSettingsTab /></I18nextProvider>); });
  return screen.getByRole('switch', { name: copy.toggle }) as HTMLButtonElement;
};
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

test('the Phone section is offered only inside the Android app', () => {
  const sidebar = <I18nextProvider i18n={i18n}><SettingsSidebar activeTab="appearance" onChange={() => {}} /></I18nextProvider>;
  render(sidebar);
  assert.equal(screen.getAllByRole('button', { name: english.mainTabs.phone }).length, 2);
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
  assert.deepEqual(ops, ['phone.status', 'phone.start', 'phone.status', 'phone.stop', 'phone.status', 'server.change']);
  for (const line of [copy.sessions, copy.privacy, copy.approval, copy.stop]) assert.ok(screen.getByText(line));
  assert.equal(screen.queryByText(copy.http), null);
});

test('missing accessibility access opens Android settings and is rechecked on return', async () => {
  status.available = false;
  const toggle = await mount();
  assert.equal(toggle.disabled, true);
  await click(copy.accessibilityAction);
  assert.equal(ops.at(-1), 'phone.accessibility');
  status = { active: false, available: true };
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await waitFor(() => assert.equal(toggle.disabled, false));
  assert.equal(screen.queryByRole('button', { name: copy.accessibilityAction }), null);
});

test('Shizuku can be set up and then turns on accessibility access', async () => {
  status = { active: false, available: false, shell: 'denied' };
  const toggle = await mount();
  assert.ok(screen.getByText(copy.adbState.denied));
  assert.equal(screen.queryByRole('button', { name: copy.accessibilityShell }), null);
  await click(copy.adbAction.denied);
  assert.ok(await screen.findByText(copy.adbState.ready));
  await click(copy.accessibilityShell);
  await waitFor(() => assert.equal(toggle.disabled, false));
  assert.deepEqual(ops, ['phone.status', 'phone.shell', 'phone.status', 'phone.enable', 'phone.status']);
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

test('every locale has the complete phone copy', () => {
  for (const locale of ['en', 'ko', 'de', 'fr', 'it', 'ja', 'ru', 'tr', 'zh-CN', 'zh-TW']) {
    const file = new URL(`../../../../i18n/locales/${locale}/settings.json`, import.meta.url);
    const translated = JSON.parse(readFileSync(file, 'utf8')) as typeof english;
    assert.ok(translated.mainTabs.phone, locale);
    assert.deepEqual(Object.keys(translated.phone), Object.keys(copy), locale);
    assert.ok(Object.values(translated.phone).every(Boolean), locale);
    assert.deepEqual(Object.keys(translated.phone.adbState), Object.keys(copy.adbState), locale);
    assert.deepEqual(Object.keys(translated.phone.adbAction), Object.keys(copy.adbAction), locale);
    assert.match(translated.phone.failed, /\{\{reason\}\}/u, locale);
  }
});
