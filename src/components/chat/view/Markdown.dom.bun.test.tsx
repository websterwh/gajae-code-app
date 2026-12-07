import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { registerPaletteOps, resetPaletteOps } from '../../../stores/usePaletteOpsStore';
import { ThemeProvider } from '../../../contexts/ThemeContext';

import { Markdown } from './Markdown';

afterEach(() => {
  cleanup();
  resetPaletteOps();
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

test('absolute HTTP(S) Markdown links always use the external browser action', () => {
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: async () => undefined };

  for (const backend of ['builtin', 'aside', 'ego'] as const) {
    const externalUrls: string[] = [];
    const builtinUrls: string[] = [];
    const unregister = registerPaletteOps({
      openBuiltinBrowser: (url) => builtinUrls.push(url),
      openExternalUrl: (url) => externalUrls.push(url),
    });
    const view = render(
      <Markdown>{`[HTTP ${backend}](http://localhost:5173/path) [HTTPS ${backend}](https://example.com/docs)`}</Markdown>,
    );

    fireEvent.click(screen.getByRole('link', { name: `HTTP ${backend}` }));
    fireEvent.click(screen.getByRole('link', { name: `HTTPS ${backend}` }));
    assert.deepEqual(externalUrls, ['http://localhost:5173/path', 'https://example.com/docs'], backend);
    assert.deepEqual(builtinUrls, [], backend);

    view.unmount();
    unregister();
  }
});

test('a transcript link cannot carry a scheme the app would not navigate to', () => {
  // The markdown in an answer is attacker-influenced text. `javascript:` runs
  // in the app, `data:` makes the app the host of a document, and `tauri://`
  // is the desktop shell's own origin - which this webview, loaded over
  // loopback HTTP, is deliberately kept off. The text stays; the link does not.
  const view = render(
    <Markdown>
      {'[run it](javascript:alert(1)) [inline doc](data:text/html,<script>alert(1)</script>) [shell](tauri://localhost/index.html) [ok](https://example.com/)'}
    </Markdown>,
  );
  for (const name of ['run it', 'inline doc', 'shell']) {
    assert.equal(screen.queryByRole('link', { name }), null, name);
    assert.ok(screen.getByText(name), `${name} is still readable`);
  }
  assert.ok(screen.getByRole('link', { name: 'ok' }), 'an https link is untouched');
  view.unmount();
});

test('code and plain-text fences have a block-bounded sticky copy toolbar outside the scrolling pre', () => {
  const view = render(
    <ThemeProvider>
      <Markdown>{['```python', 'print(1)', 'print(2)', '```', '', '```text', 'first', 'second', '```', '', 'inline `code`'].join('\n')}</Markdown>
    </ThemeProvider>,
  );
  const toolbars = [...view.container.querySelectorAll('[data-code-block-toolbar]')];
  assert.equal(toolbars.length, 2);
  for (const toolbar of toolbars) {
    assert.ok(toolbar.classList.contains('sticky'));
    assert.ok(toolbar.classList.contains('top-0'));
    assert.ok(toolbar.classList.contains('pointer-events-none'));
    assert.equal(toolbar.nextElementSibling?.tagName, 'PRE');
    assert.ok(toolbar.parentElement?.classList.contains('isolate'));
    assert.equal(toolbar.parentElement?.classList.contains('overflow-hidden'), false);
    const button = toolbar.querySelector('button');
    assert.ok(button?.classList.contains('pointer-events-auto'));
    assert.equal(button?.classList.contains('opacity-0'), false);
  }
  assert.equal(view.container.querySelectorAll('button').length, 2);
});
