import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createInstance } from 'i18next';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';

import { ThemeProvider } from '../../../contexts/ThemeContext';
import { DESKTOP_RELEASES_URL } from '../../../constants/branding';
import english from '../../../i18n/locales/en/settings.json';
import { useEscapeToAbort } from '../../chat/hooks/useEscapeToAbort';
import { markDesktopShell } from '../../../utils/externalLink';

import Settings from './Settings';

const i18n = createInstance();
await i18n.init({ lng: 'en', resources: { en: { settings: english } } });
const originalFetch = globalThis.fetch;
const originalOverflow = document.body.style.overflow;

beforeEach(() => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ success: true }), {
    headers: { 'Content-Type': 'application/json' },
  })) as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  document.body.style.overflow = originalOverflow;
  localStorage.clear();
});

async function waitForFocus(element: HTMLElement, message: string) {
  // Comparing DOM objects makes assertion formatting block the RAF we await.
  await waitFor(() => assert.equal(document.activeElement === element, true, message), {
    onTimeout: (error) => error,
  });
}

function mount() {
  let closeCount = 0;
  let abortCount = 0;
  function Harness() {
    const [open, setOpen] = useState(false);
    useEscapeToAbort(true, () => { abortCount++; });
    return <>
      <button onClick={() => setOpen(true)}>Open settings</button>
      {/* SidebarModals unmounts Settings on close, rather than retaining it. */}
      {open && <Settings isOpen onClose={() => { closeCount++; setOpen(false); }} />}
    </>;
  }
  render(<I18nextProvider i18n={i18n}><ThemeProvider><Harness /></ThemeProvider></I18nextProvider>);
  const opener = screen.getByRole('button', { name: 'Open settings' });
  const open = () => {
    act(() => opener.focus());
    fireEvent.click(opener);
  };
  return { opener, open, closeCount: () => closeCount, abortCount: () => abortCount };
}

test('Settings has a named modal and close button, autofocuses inside, and restores focus after clicking close', async () => {
  const view = mount();
  view.open();
  const dialog = screen.getByRole('dialog', { name: 'Settings' });
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  const close = within(dialog).getByRole('button', { name: 'Close settings' });
  await waitForFocus(close, 'Settings close button receives initial focus');
  await act(async () => { fireEvent.click(close); });
  assert.equal(view.closeCount(), 1);
  assert.equal(screen.queryByRole('dialog') === null, true, 'Settings closes after clicking its close button');
  await waitForFocus(view.opener, 'Closing Settings restores focus to its opener');
});

test('Escape on either Appearance navigation button closes Settings once and restores focus and scrolling', async () => {
  document.body.style.overflow = 'scroll';
  const view = mount();
  for (const index of [0, 1]) {
    view.open();
    const appearance = screen.getAllByRole('button', { name: 'Appearance' })[index];
    await waitForFocus(screen.getByRole('button', { name: 'Close settings' }), 'Settings receives focus before Escape');
    act(() => appearance.focus());
    assert.equal(document.body.style.overflow, 'hidden');
    await act(async () => { fireEvent.keyDown(appearance, { key: 'Escape' }); });
    assert.equal(view.closeCount(), index + 1);
    assert.equal(view.abortCount(), 0, 'closing Settings must not abort the background run');
    assert.equal(screen.queryByRole('button', { name: 'Close settings' }) === null, true, 'Escape closes Settings');
    await waitForFocus(view.opener, 'Escape restores focus to the Settings opener');
    assert.equal(document.body.style.overflow, 'scroll');
  }
  fireEvent.keyDown(view.opener, { key: 'Escape' });
  assert.equal(view.abortCount(), 1, 'the chat shortcut resumes after Settings closes');
});

test('Tab and Shift+Tab stay inside Settings at both ends of the Appearance controls', async () => {
  const view = mount();
  view.open();
  const dialog = screen.getByRole('dialog', { name: 'Settings' });
  const first = within(dialog).getByRole('button', { name: 'Close settings' });
  // Project sorting closes the Appearance tab, so its select is the last control.
  const last = within(dialog).getAllByRole('combobox').at(-1)!;
  await waitForFocus(first, 'Settings close button receives initial focus');
  act(() => last.focus());
  await act(async () => { fireEvent.keyDown(last, { key: 'Tab' }); });
  await waitForFocus(first, 'Tab wraps focus to the first Settings control');
  await act(async () => { fireEvent.keyDown(first, { key: 'Tab', shiftKey: true }); });
  await waitForFocus(last, 'Shift+Tab wraps focus to the last Settings control');
  assert.equal(view.closeCount(), 0);
});


test('desktop settings navigation can scroll independently of the settings content', async () => {
  const view = mount();
  view.open();
  const dialog = screen.getByRole('dialog', { name: 'Settings' });
  const nav = within(dialog).getByRole('navigation', { name: 'Settings' });
  assert.ok(nav.classList.contains('min-h-0'), 'navigation can shrink in a short modal');
  assert.ok(nav.firstElementChild?.classList.contains('overflow-y-auto'), 'main navigation scrolls vertically');
  assert.ok(nav.firstElementChild?.classList.contains('min-h-0'), 'scrollable main navigation can shrink');
  assert.ok(nav.parentElement?.classList.contains('min-h-0'));
  for (const button of within(nav).getAllByRole('button')) assert.ok(button.classList.contains('shrink-0'), 'rows keep their height rather than compressing');
  const main = within(dialog).getByRole('main');
  assert.ok(main.classList.contains('overflow-y-auto'), 'the content has its own scrollbar');
  assert.ok(main.classList.contains('min-h-0'));
  assert.ok(main.classList.contains('overscroll-contain'));
  assert.ok(main.firstElementChild?.classList.contains('settings-content-enter'), 'preserve the tab entrance animation');
  assert.ok(dialog.previousElementSibling?.classList.contains('backdrop-blur-xs'), 'preserve the dialog blur');
  const pinnedFooter = nav.lastElementChild as HTMLElement;
  assert.ok(pinnedFooter.classList.contains('shrink-0'), 'About and download stay pinned at the bottom of the sidebar');
  const about = within(pinnedFooter).getByRole('button', { name: english.mainTabs.about });
  const desktopDownload = within(pinnedFooter).getByRole('link', { name: english.downloadDesktopApp });
  assert.equal(desktopDownload.previousElementSibling, about, 'Download desktop app appears directly below About');
  assert.equal(desktopDownload.getAttribute('href'), DESKTOP_RELEASES_URL, 'download opens the official releases page');
  assert.equal(desktopDownload.getAttribute('target'), '_blank');
  assert.equal(desktopDownload.getAttribute('rel'), 'noopener noreferrer');
  const downloads = within(dialog).getAllByRole('link', { name: english.downloadDesktopApp });
  assert.equal(downloads.length, 2, 'desktop and mobile both expose the download link');
  assert.equal(downloads[1].getAttribute('href'), DESKTOP_RELEASES_URL);
  const mobileAbout = within(dialog).getAllByRole('button', { name: english.mainTabs.about })[1];
  assert.equal(downloads[1].previousElementSibling, mobileAbout, 'mobile download follows About in the navigation');
  await act(async () => { fireEvent.click(about); });
  assert.ok(about.classList.contains('bg-accent'));
});


test('remote native Settings exposes offline devices even without computer-use permission', async () => {
  const scope = window as Window & { __GAJAE_REMOTE_NATIVE__?: boolean; __GAJAE_NATIVE_BROWSER_TOKEN__?: string };
  const originalAssign = window.location.assign;
  const navigations: string[] = [];
  scope.__GAJAE_REMOTE_NATIVE__ = true;
  scope.__GAJAE_NATIVE_BROWSER_TOKEN__ = 'fixture-token';
  Object.defineProperty(window.location, 'assign', {
    configurable: true,
    value: (url: string | URL) => { navigations.push(String(url)); },
  });
  globalThis.fetch = (async (input) => new Response(JSON.stringify(
    String(input).endsWith('/remote-computers') ? { devices: [{ id: 'existing', name: 'Agent Desktop', os: 'macOS', enabled: true, connected: false }] } :
    String(input).endsWith('/automation/status') ? { computerUse: { enabled: false } } :
    String(input).endsWith('/automation/grants') ? { always: { origins: [], applications: [] } } : { success: true },
  ))) as typeof fetch;
  try {
    const view = mount();
    view.open();
    assert.equal(screen.queryByRole('link', { name: english.downloadDesktopApp }), null);
    fireEvent.click(screen.getAllByRole('button', { name: 'Desktop devices' })[0]);
    assert.ok(await screen.findByText(/macOS · Offline/));
    assert.ok(screen.getByRole('img', { name: 'Companion offline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage this computer' }));
    assert.equal(navigations.length, 1);
    const request = new URL(navigations[0]);
    assert.equal(request.protocol, 'gajae-desktop:');
    assert.equal(request.hostname, 'panel');
    assert.deepEqual(Object.fromEntries(request.searchParams), {
      token: 'fixture-token', id: 'workspace', action: 'open-settings',
    });
    assert.equal(screen.queryByRole('alert'), null, 'the native settings request was accepted');
  } finally {
    delete scope.__GAJAE_REMOTE_NATIVE__;
    delete scope.__GAJAE_NATIVE_BROWSER_TOKEN__;
    Object.defineProperty(window.location, 'assign', { configurable: true, value: originalAssign });
  }
});

test('local desktop Settings hides downloads, packages and remote-device management', () => {
  markDesktopShell(true);
  try {
    const view = mount();
    view.open();
    assert.equal(screen.queryByRole('link', { name: english.downloadDesktopApp }), null);
    assert.equal(screen.queryByRole('button', { name: 'Desktop devices' }), null);
    assert.equal(screen.queryByRole('button', { name: english.mainTabs.packages }), null);
  } finally {
    markDesktopShell(false);
  }
});
