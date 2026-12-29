import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { APP_UI_COMMANDS, RUNTIME_COMMAND_ALIASES, TUI_ONLY_COMMAND_HINTS, APP_UNSUPPORTED_COMMAND_HINTS } from '../appUiCommands';
import { GJC_APP_BUILTIN_COMMANDS } from '../../../../server/gjc-command-surface.generated';

import { CommandText } from './CommandText';
import { githubRepository, LinkedText, textLinks } from './LinkedText';

test('plain URLs become links and GitHub URLs become repository badges without losing the full destination', () => {
  const text = 'Read https://example.com/docs and https://github.com/websterwh/gajae-code-app/issues/67.';
  const html = renderToStaticMarkup(createElement(LinkedText, { text }));
  assert.match(html, /href="https:\/\/example.com\/docs"/u);
  assert.match(html, /href="https:\/\/github.com\/websterwh\/gajae-code-app\/issues\/67"/u);
  assert.match(html, /<span class="truncate">https:\/\/github.com\/websterwh\/gajae-code-app\/issues\/67<\/span>/u);
  assert.match(html, /<svg/u);
  assert.equal(githubRepository('https://github.com.evil.test/user/repo'), null);
  assert.equal(githubRepository('https://github.com/user'), null);
  assert.equal(githubRepository('javascript:alert(1)'), null);
  assert.equal(textLinks('(https://example.com/a_(b)).')[0]?.href, 'https://example.com/a_(b)');
});

test('every app/runtime command, alias and local notice highlights only its command token', () => {
  const runtime = GJC_APP_BUILTIN_COMMANDS.map(command => ({ name: `/${command.name}` }));
  const names = new Set([...APP_UI_COMMANDS.map(command => command.name), ...runtime.map(command => command.name), ...Object.keys(RUNTIME_COMMAND_ALIASES), ...Object.keys(TUI_ONLY_COMMAND_HINTS), ...Object.keys(APP_UNSUPPORTED_COMMAND_HINTS).map(command => command.split(' ')[0]!)]);
  for (const name of names) {
    const html = renderToStaticMarkup(createElement(CommandText, { text: `${name} arguments https://example.com`, commands: runtime }));
    assert.ok(html.includes(`>${name}</span>`), name);
    assert.ok(!html.includes('arguments</span>'), name);
  }
  assert.doesNotMatch(renderToStaticMarkup(createElement(CommandText, { text: '/tmp/file' })), /data-command-chip/u);
});

test('LinkedText overlay uses transparent text by default and primary text only in text-layer mode', () => {
  const text = 'Check https://github.com/websterwh/gajae-code-app/actions/runs/50609903997';
  const overlayHtml = renderToStaticMarkup(createElement(LinkedText, { text, overlay: true }));
  assert.match(overlayHtml, /text-transparent/u);
  assert.doesNotMatch(overlayHtml, /text-primary/u);
  assert.match(overlayHtml, /underline/u);

  const textLayerHtml = renderToStaticMarkup(createElement(LinkedText, { text, overlay: 'text' }));
  assert.match(textLayerHtml, /text-primary/u);
  assert.doesNotMatch(textLayerHtml, /text-transparent/u);
});
