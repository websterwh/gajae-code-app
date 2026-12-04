import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ToolRenderer } from './ToolRenderer';

test('tool cards keep a running badge for metadata-only and nonempty partial results', () => {
  for (const content of ['', 'Already streamed output']) {
    const render = (isFinal: boolean) => renderToStaticMarkup(createElement(ToolRenderer, {
      toolName: 'bash', toolInput: { command: 'pwd' }, mode: 'input', density: 'detailed',
      toolResult: { content, isError: false, isFinal, toolUseResult: { terminalId: 'terminal-1' } },
    }));
    assert.match(render(false), />Running</);
    assert.doesNotMatch(render(true), />Running</);
  }
});

test('an interrupted ask stops spinning while a live ask awaits an answer', () => {
  const markup = (runActive: boolean) => renderToStaticMarkup(createElement(ToolRenderer, {
    toolName: 'ask', toolInput: { questions: [{ question: 'Which option?', options: [] }] },
    mode: 'input', density: 'detailed', runActive,
  }));
  assert.match(markup(true), /Awaiting answer/);
  assert.match(markup(true), /animate-spin/);
  assert.doesNotMatch(markup(false), /animate-spin/);
  assert.match(markup(false), /Interrupted/);
  assert.doesNotMatch(markup(false), /Skipped/);
});
