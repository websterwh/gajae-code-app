import assert from 'node:assert/strict';
import { test } from 'node:test';

import { convertMarkdownToPlainText as plain } from './MessageCopyControl';

test('copy as text keeps link destinations without duplicating bare ones', () => {
  assert.equal(plain('See [the docs](https://example.com/a_b_c).'), 'See the docs (https://example.com/a_b_c).');
  assert.equal(plain('[https://example.com/x](https://example.com/x)'), 'https://example.com/x');
  assert.equal(plain('[wiki](https://en.wikipedia.org/wiki/A_(b) "Title")'), 'wiki (https://en.wikipedia.org/wiki/A_(b))');
  assert.equal(plain('[file](src/my_file_name.ts)'), 'file (src/my_file_name.ts)');
});

test('copy as text does not strip underscores or asterisks from URLs', () => {
  assert.equal(plain('Open https://example.com/my_page_name?q=*a* now'), 'Open https://example.com/my_page_name?q=*a* now');
  assert.equal(plain('<https://example.com/a_b_c>'), 'https://example.com/a_b_c');
  assert.equal(plain('https://youtu.be/abc_'), 'https://youtu.be/abc_');
  assert.equal(plain('**https://example.com/a_b** and _see https://example.com/c_d_.'), 'https://example.com/a_b and see https://example.com/c_d.');
});
