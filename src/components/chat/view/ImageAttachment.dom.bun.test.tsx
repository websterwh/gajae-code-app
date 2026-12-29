import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render } from '@testing-library/react';

import ImageAttachment from './ImageAttachment';

afterEach(cleanup);

for (const [name, type, tag] of [['photo.png', 'image/png', 'IMG'], ['clip.mp4', 'video/mp4', 'VIDEO']]) {
  test(`a draft ${tag.toLowerCase()} opens full screen and closes on Escape or a tap, without removing it`, () => {
    let removed = 0;
    let parentClicks = 0;
    const view = render(<div onClick={() => { parentClicks += 1; }}>
      <ImageAttachment file={new File(['x'], name, { type })} onRemove={() => { removed += 1; }} />
    </div>);
    const thumbnail = view.getByRole('button', { name: `Expand ${name}` });
    fireEvent.click(thumbnail);
    const dialog = view.getByRole('dialog', { name });
    const media = dialog.querySelector(tag.toLowerCase())!;
    assert.ok(media.getAttribute('src'));
    if (tag === 'VIDEO') assert.ok(media.hasAttribute('controls') && media.hasAttribute('playsinline'));
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(view.queryByRole('dialog'), null);
    fireEvent.click(thumbnail);
    parentClicks = 0;
    fireEvent.click(view.getByRole('dialog'));
    assert.equal(view.queryByRole('dialog'), null);
    assert.equal(parentClicks, 0);
    assert.equal(removed, 0);
    fireEvent.click(view.getByRole('button', { name: 'Remove attachment' }));
    assert.equal(removed, 1);
  });
}

test('a TypeScript source labelled as an MPEG stream stays a file card', () => {
  const view = render(<ImageAttachment file={new File(['x'], 'index.ts', { type: 'video/mp2t' })} onRemove={() => {}} />);
  assert.equal(view.queryByRole('button', { name: /Expand/ }), null);
});
