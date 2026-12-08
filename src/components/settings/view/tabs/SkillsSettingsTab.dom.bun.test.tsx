import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';

import english from '../../../../i18n/locales/en/settings.json';

import SkillsSettingsTab from './SkillsSettingsTab';

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

test('lists installed and bundled skills, and only opens the custom form on demand', async () => {
  let installed = [{ name: 'review', description: 'Review changes', scope: 'global', command: '/skill:review', enabled: true, path: '/agent/skills/review/SKILL.md', updatedAt: null }];
  let posts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.startsWith('/api/projects?')) return Response.json({ success: true, data: { projects: [] } });
    if (path === '/api/skills' && init?.method === 'POST') {
      posts += 1;
      installed = [...installed, { ...installed[0], name: 'my-skill', command: '/skill:my-skill', path: '/agent/skills/my-skill/SKILL.md' }];
      return Response.json({ success: true, data: { skill: installed.at(-1) } }, { status: 201 });
    }
    if (path.startsWith('/api/skills?')) return Response.json({ success: true, data: { skills: installed, bundledSkills: [{ name: 'ultragoal', description: 'Plan goals' }] } });
    return Response.json({ success: false }, { status: 404 });
  }) as typeof fetch;
  const i18n = createInstance();
  await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { settings: english } }, interpolation: { escapeValue: false } });
  render(<I18nextProvider i18n={i18n}><SkillsSettingsTab /></I18nextProvider>);
  await screen.findByText('/skill:review');
  await screen.findByText('/skill:ultragoal');
  assert.equal(screen.queryByRole('textbox', { name: english.skills.content }), null);
  const add = screen.getByRole('button', { name: english.skills.addTitle });
  assert.equal(add.getAttribute('aria-expanded'), 'false');
  fireEvent.click(add);
  assert.ok(screen.getByRole('textbox', { name: english.skills.content }));
  fireEvent.click(screen.getByRole('button', { name: english.mcp.cancel }));
  assert.equal(screen.queryByRole('textbox', { name: english.skills.content }), null);
  fireEvent.click(screen.getByRole('button', { name: english.skills.addTitle }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: english.mcp.install })); });
  await waitFor(() => assert.equal(posts, 1));
  await screen.findByText('/skill:my-skill');
  assert.equal(screen.queryByRole('textbox', { name: english.skills.content }), null);
});


test('skills.sh search and explicit install use the current scope and refresh the installed list', async () => {
  let installed: Array<{name: string; description: string; scope: string; command: string; enabled: boolean; path: string; updatedAt: null}> = [];
  let posted: unknown;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.startsWith('/api/projects?')) return Response.json({ success: true, data: { projects: [] } });
    if (path === '/api/skills/registry/search?q=react') return Response.json({ success: true, data: { skills: [{ id: 'vercel/skills/react', name: 'React', slug: 'react', source: 'vercel/skills', installs: 123 }] } });
    if (path === '/api/skills/registry/install') {
      posted = JSON.parse(String(init?.body));
      installed = [{ name: 'react', description: 'React patterns', scope: 'global', command: '/skill:react', enabled: true, path: '/agent/skills/react/SKILL.md', updatedAt: null }];
      return Response.json({ success: true, data: { skill: installed[0] } });
    }
    if (path.startsWith('/api/skills?')) return Response.json({ success: true, data: { skills: installed } });
    return Response.json({ success: false }, { status: 404 });
  }) as typeof fetch;
  const i18n = createInstance();
  await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { settings: english } }, interpolation: { escapeValue: false } });
  render(<I18nextProvider i18n={i18n}><SkillsSettingsTab /></I18nextProvider>);
  fireEvent.change(screen.getByRole('textbox', { name: 'Search skills.sh' }), { target: { value: 'react' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Search skills.sh' })); });
  assert.ok(screen.getByRole('link', { name: 'React' }));
  fireEvent.click(screen.getByRole('button', { name: english.mcp.install }));
  assert.equal(posted, undefined);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm install' })); });
  assert.deepEqual(posted, { id: 'vercel/skills/react', scope: 'global' });
  assert.ok(screen.getByText('/skill:react'));
});
