import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { desktopToolOutputs } from './generate-desktop-tools.mjs';

test('worker, server and companion catalogs match the reviewed declaration', async () => {
  for (const [name, content] of await desktopToolOutputs()) assert.equal(await readFile(new URL('../' + name, import.meta.url), 'utf8'), content, name);
});
