import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  appendImagesInputTag,
  isAllowedImageSourcePath,
  isVideoAttachment,
  normalizeImageDescriptors,
  parseImagesInputTag,
  preparePromptAttachments,
  resolveImageMediaType,
  toImageAttachments,
} from '@/shared/image-attachments.js';

const gajaeAssetRoot = path.join(os.homedir(), '.gajae-app', 'assets');

test('attachment descriptors retain trimmed paths and discard unusable inputs', () => {
  const suppliedAttachments = [
    { path: ' .gajae-app/assets/gajae-board.png ', name: 'gajae-board.png', mimeType: 'image/png' },
    ' workspaces/gajae/reference.jpg ',
    { name: 'pathless.png' },
    42,
    null,
    '',
  ];

  assert.deepEqual(normalizeImageDescriptors(suppliedAttachments), [
    { path: '.gajae-app/assets/gajae-board.png', name: 'gajae-board.png', mimeType: 'image/png' },
    { path: 'workspaces/gajae/reference.jpg' },
  ]);
  for (const malformedInput of [undefined, 'not-an-array']) {
    assert.deepEqual(normalizeImageDescriptors(malformedInput), []);
  }
});

test('image tags preserve the authored prompt and normalize portable attachment paths', () => {
  const prompt = 'Review the Gajae project dashboard.\n\nCall out the migration status.';
  const taggedPrompt = appendImagesInputTag(prompt, [
    { path: '.gajae-app/assets/dashboard.png' },
    { path: '.gajae-app\\assets\\release-notes.jpg' },
  ]);

  assert.ok(taggedPrompt.startsWith(prompt));
  assert.match(taggedPrompt, /<images_input>[\s\S]*<\/images_input>/);
  assert.match(taggedPrompt, /The user attached 2 image\(s\)/);
  assert.deepEqual(parseImagesInputTag(taggedPrompt), {
    text: prompt,
    imagePaths: ['.gajae-app/assets/dashboard.png', '.gajae-app/assets/release-notes.jpg'],
    attachments: [
      { path: '.gajae-app/assets/dashboard.png' },
      { path: '.gajae-app/assets/release-notes.jpg' },
    ],
  });
});

test('parsing keeps safe original names and consumes the application-generated final tag', () => {
  const namedAttachment = parseImagesInputTag(appendImagesInputTag('Compare the two releases', [
    { path: 'C:/Users/gajae/.gajae-app/assets/release-a.png', name: 'release (approved).png' },
    { path: 'C:/Users/gajae/.gajae-app/assets/release-b.jpg' },
  ]));
  assert.deepEqual(namedAttachment, {
    text: 'Compare the two releases',
    imagePaths: ['C:/Users/gajae/.gajae-app/assets/release-a.png', 'C:/Users/gajae/.gajae-app/assets/release-b.jpg'],
    attachments: [
      { path: 'C:/Users/gajae/.gajae-app/assets/release-a.png', name: 'release approved.png' },
      { path: 'C:/Users/gajae/.gajae-app/assets/release-b.jpg' },
    ],
  });

  const authoredTag = 'What does <images_input> mean here?\n\n<images_input>\nuser prose, not attachment data\n</images_input>\n\nCheck the implementation.';
  const parsed = parseImagesInputTag(appendImagesInputTag(authoredTag, [
    { path: 'C:/Users/gajae/.gajae-app/assets/actual.png' },
  ]));
  assert.match(parsed.text, /user prose, not attachment data/);
  assert.match(parsed.text, /Check the implementation\./);
  assert.deepEqual(parsed.imagePaths, ['C:/Users/gajae/.gajae-app/assets/actual.png']);
});

test('no attachment input leaves ordinary prompts untouched', () => {
  for (const attachments of [[], undefined]) {
    assert.equal(appendImagesInputTag('inspect the workspace', attachments), 'inspect the workspace');
  }

  const ordinaryPrompt = 'Plain project notes with [brackets] and JSON ["like this"].';
  assert.deepEqual(parseImagesInputTag(ordinaryPrompt), {
    text: ordinaryPrompt,
    imagePaths: [],
    attachments: [],
  });
});

test('the carrier survives flattened transport and ignores malformed attachment data', () => {
  const flattenedCarrier = appendImagesInputTag('Ready for review?', [
    { path: 'C:/Users/gajae/.gajae-app/assets/review.jpg' },
  ]).replace(/\s*\r?\n\s*/g, ' ').trim();

  assert.equal(flattenedCarrier.includes('\n'), false);
  const flattened = parseImagesInputTag(flattenedCarrier);
  assert.equal(flattened.text, 'Ready for review?');
  assert.deepEqual(flattened.imagePaths, ['C:/Users/gajae/.gajae-app/assets/review.jpg']);
  assert.deepEqual(parseImagesInputTag('prompt\n\n<images_input>\nnot json here\n</images_input>'), {
    text: 'prompt',
    imagePaths: [],
    attachments: [],
  });
});

test('attachment records infer supported media types and only expose approved source roots', () => {
  assert.deepEqual(toImageAttachments(['workspace\\gajae\\diagram.png', 'docs/release.jpg']), [
    { path: 'workspace/gajae/diagram.png' },
    { path: 'docs/release.jpg' },
  ]);

  const mediaTypes = [
    [{ path: 'preview.bin', mimeType: 'image/webp' }, 'image/webp'],
    [{ path: 'preview.JPG' }, 'image/jpeg'],
    [{ path: 'preview.png' }, 'image/png'],
    [{ path: 'preview.unknown' }, null],
  ] as const;
  for (const [descriptor, mediaType] of mediaTypes) {
    assert.equal(resolveImageMediaType(descriptor), mediaType);
  }

  const projectRoot = path.join(os.tmpdir(), 'gajae-image-review');
  const pathPolicy = [
    [path.join(gajaeAssetRoot, 'uploaded-preview.png'), true],
    [path.join(projectRoot, 'docs', 'architecture.png'), true],
    [path.join(os.homedir(), '.ssh', 'id_rsa'), false],
    [path.join(projectRoot, '..', 'other-workspace', 'outside.png'), false],
    [projectRoot, false],
  ] as const;
  for (const [candidate, permitted] of pathPolicy) {
    assert.equal(isAllowedImageSourcePath(candidate, projectRoot), permitted, candidate);
  }
});

test('preparePromptAttachments passes allowed raster images inline and falls back when needed', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'gajae-img-attach-'));
  try {
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const pngPath = path.join(workspace, 'shot.png');
    const svgPath = path.join(workspace, 'diagram.svg');
    writeFileSync(pngPath, pngBytes);
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');

    // Raster image on a vision model rides inline with bare user text.
    const inline = await preparePromptAttachments('What is this?', [{ path: pngPath, name: 'shot.png', mimeType: 'image/png' }], {
      cwd: workspace,
      supportsVision: true,
    });
    assert.equal(inline.text, 'What is this?');
    assert.deepEqual(inline.images, [{
      type: 'image',
      data: pngBytes.toString('base64'),
      mimeType: 'image/png',
    }]);

    // Non-vision model falls back to <images_input>.
    const nonVision = await preparePromptAttachments('What is this?', [{ path: pngPath, name: 'shot.png', mimeType: 'image/png' }], {
      cwd: workspace,
      supportsVision: false,
    });
    assert.equal(nonVision.images.length, 0);
    assert.match(nonVision.text, /<images_input>/);

    // SVG falls back to <images_input> instead of inline ImageContent.
    const svg = await preparePromptAttachments('Check svg', [{ path: svgPath, name: 'diagram.svg', mimeType: 'image/svg+xml' }], {
      cwd: workspace,
      supportsVision: true,
    });
    assert.equal(svg.images.length, 0);
    assert.match(svg.text, /<images_input>/);

    // Oversized raster image falls back to <images_input>.
    const oversized = await preparePromptAttachments('Big image', [{ path: pngPath, name: 'shot.png', mimeType: 'image/png' }], {
      cwd: workspace,
      supportsVision: true,
      maxInlineBytes: 4,
    });
    assert.equal(oversized.images.length, 0);
    assert.match(oversized.text, /<images_input>/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('an image is sent with the type of its bytes, not of its name or upload', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'gajae-img-type-'));
  try {
    const webp = Buffer.from('RIFF\xdc,\x01\x00WEBPVP8 ', 'latin1');
    const mislabelled = path.join(workspace, 'photo.jpg');
    writeFileSync(mislabelled, webp);
    const sent = await preparePromptAttachments('Look', [{ path: mislabelled, mimeType: 'image/jpeg' }], { cwd: workspace });
    assert.deepEqual(sent.images, [{ type: 'image', data: webp.toString('base64'), mimeType: 'image/webp' }]);
    assert.equal(sent.text, 'Look');

    // Bytes no provider accepts inline must not fail the turn; the path is named instead.
    const heic = path.join(workspace, 'camera.jpg');
    writeFileSync(heic, Buffer.from('\0\0\0\x18ftypheic', 'latin1'));
    const named = await preparePromptAttachments('Look', [{ path: heic, mimeType: 'image/jpeg' }], { cwd: workspace });
    assert.deepEqual(named.images, []);
    assert.match(named.text, /camera\.jpg/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('preparePromptAttachments labels videos accurately and uses extracted frames', async () => {
  assert.equal(isVideoAttachment({ path: 'clip.mp4' }), true);
  assert.equal(isVideoAttachment({ path: 'blob.bin', mimeType: 'video/webm' }), true);
  assert.equal(isVideoAttachment({ path: 'shot.png', mimeType: 'image/png' }), false);

  const workspace = mkdtempSync(path.join(os.tmpdir(), 'gajae-vid-attach-'));
  try {
    const videoPath = path.join(workspace, 'clip.mp4');
    writeFileSync(videoPath, 'fake-mp4');
    const stubFrame = { type: 'image' as const, data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'), mimeType: 'image/jpeg' };

    const prepared = await preparePromptAttachments('What happens in this clip?', [{ path: videoPath, name: 'clip.mp4', mimeType: 'video/mp4' }], {
      cwd: workspace,
      supportsVision: true,
      extractVideoFrames: async () => ({ frames: [stubFrame], durationSec: 3, width: 160, height: 120 }),
    });
    assert.deepEqual(prepared.images, [stubFrame]);
    assert.doesNotMatch(prepared.text, /<images_input>/);
    assert.doesNotMatch(prepared.text, /attached 1 image\(s\)/);
    assert.match(prepared.text, /<videos_input>/);
    assert.match(prepared.text, /attached 1 video\(s\)/);
    assert.match(prepared.text, /160x120/);

    const nonVision = await preparePromptAttachments('Summarize', [{ path: videoPath, name: 'clip.mp4', mimeType: 'video/mp4' }], {
      cwd: workspace,
      supportsVision: false,
      extractVideoFrames: async () => ({ frames: [], durationSec: 3, width: 160, height: 120 }),
    });
    assert.equal(nonVision.images.length, 0);
    assert.match(nonVision.text, /<videos_input>/);
    assert.match(nonVision.text, /Inline video frames are unavailable/);
    assert.doesNotMatch(nonVision.text, /attached 1 image\(s\)/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('preparePromptAttachments extracts video key frames with real ffmpeg when available', async (t) => {
  if (!hasFfmpeg()) {
    t.skip('ffmpeg is not installed in this environment');
    return;
  }

  const workspace = mkdtempSync(path.join(os.tmpdir(), 'gajae-vid-ffmpeg-'));
  try {
    const videoPath = path.join(workspace, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error',
      '-f', 'lavfi',
      '-i', 'color=c=blue:s=160x120:d=3',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-y', videoPath,
    ]);

    const prepared = await preparePromptAttachments('What happens in this clip?', [{ path: videoPath, name: 'clip.mp4', mimeType: 'video/mp4' }], {
      cwd: workspace,
      supportsVision: true,
    });
    assert.ok(prepared.images.length >= 1, 'expected at least one extracted JPEG frame');
    assert.equal(prepared.images[0]!.mimeType, 'image/jpeg');
    assert.match(prepared.text, /<videos_input>/);
    assert.match(prepared.text, /160x120/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
