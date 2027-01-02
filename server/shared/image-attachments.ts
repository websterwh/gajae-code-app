import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type ImageAttachmentDescriptor = { path: string; name?: string; mimeType?: string };
export type InlineImageContent = { type: 'image'; data: string; mimeType: string };
export type PreparedVideoFrames = {
  frames: InlineImageContent[];
  durationSec?: number;
  width?: number;
  height?: number;
};
export type PreparedPromptAttachments = {
  text: string;
  images: InlineImageContent[];
};
type ParsedImageAttachment = { path: string; name?: string };
export type ParsedImagesInput = {
  text: string;
  imagePaths: string[];
  attachments: ParsedImageAttachment[];
};

const MEDIA_TYPES: Record<string, string> = Object.fromEntries([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
]);
const VIDEO_MEDIA_TYPES: Record<string, string> = Object.fromEntries([
  ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'], ['.mkv', 'video/x-matroska'], ['.avi', 'video/x-msvideo'],
  ['.3gp', 'video/3gpp'],
]);
const DEFAULT_MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_VIDEO_FRAMES = 4;
const MAX_VIDEO_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_VIDEO_FRAME_BYTES = 12 * 1024 * 1024;
const TAG = /\s*<images_input>([\s\S]*?)<\/images_input>\s*/g;
const ENTRY = /\d+\.\s+(.+?)(?=\s+\d+\.\s+|\s*$)/g;
const RECORDED_NAME = /\(original name: ([^)]*)\)\s*$/;

export function getGlobalImageAssetsDir(): string {
  return path.join(os.homedir(), '.gajae-app', 'assets');
}

export function normalizeImageDescriptors(images: unknown): ImageAttachmentDescriptor[] {
  if (!Array.isArray(images)) return [];

  const descriptors: ImageAttachmentDescriptor[] = [];
  for (const image of images) {
    if (typeof image === 'string') {
      const imagePath = image.trim();
      if (imagePath) descriptors.push({ path: imagePath });
      continue;
    }
    if (!image || typeof image !== 'object') continue;

    const candidate = image as Record<string, unknown>;
    const imagePath = typeof candidate.path === 'string' ? candidate.path.trim() : '';
    if (!imagePath) continue;
    descriptors.push({
      path: imagePath,
      name: typeof candidate.name === 'string' ? candidate.name : undefined,
      mimeType: typeof candidate.mimeType === 'string' ? candidate.mimeType : undefined,
    });
  }
  return descriptors;
}

export function toPosixPath(value: string): string {
  return value.replaceAll('\\', '/');
}

function directoryAliases(directory: string): string[] {
  const logicalPath = path.resolve(directory);
  try {
    const physicalPath = path.resolve(realpathSync(directory));
    return physicalPath === logicalPath ? [logicalPath] : [logicalPath, physicalPath];
  } catch {
    return [logicalPath];
  }
}

function containsFile(directory: string, candidate: string): boolean {
  const directoryPrefix = `${path.resolve(directory)}${path.sep}`;
  return path.resolve(candidate).startsWith(directoryPrefix);
}

export function isAllowedImageSourcePath(resolvedPath: string, cwd?: string): boolean {
  const allowedRoots = [getGlobalImageAssetsDir(), cwd || process.cwd()];
  for (const root of allowedRoots) {
    for (const rootAlias of directoryAliases(root)) {
      if (containsFile(rootAlias, resolvedPath)) return true;
    }
  }
  return false;
}

export function resolveImageMediaType(descriptor: ImageAttachmentDescriptor): string | null {
  const extension = path.extname(descriptor.path).toLowerCase();
  return descriptor.mimeType || MEDIA_TYPES[extension] || VIDEO_MEDIA_TYPES[extension] || null;
}

export function isVideoAttachment(descriptor: ImageAttachmentDescriptor): boolean {
  const mime = descriptor.mimeType?.trim().toLowerCase();
  if (mime?.startsWith('video/')) return true;
  const extension = path.extname(descriptor.path).toLowerCase();
  return extension in VIDEO_MEDIA_TYPES;
}

function resolveAllowedAttachmentPath(filePath: string, cwd?: string): string | null {
  let resolved: string;
  try {
    resolved = realpathSync(filePath);
  } catch {
    return null;
  }
  return isAllowedImageSourcePath(resolved, cwd) ? resolved : null;
}

function cleanOriginalName(name: string | undefined): string | undefined {
  const cleaned = name?.replace(/[()\r\n]/g, '').trim();
  return cleaned || undefined;
}

async function probeVideoMetadata(filePath: string): Promise<{ durationSec?: number; width?: number; height?: number }> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height',
        '-show_entries', 'format=duration',
        '-of', 'json',
        filePath,
      ],
      { timeout: 10_000, maxBuffer: 256 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ width?: number; height?: number }>;
      format?: { duration?: string | number };
    };
    const stream = parsed.streams?.[0];
    const durationRaw = parsed.format?.duration;
    const durationNum = typeof durationRaw === 'number' ? durationRaw : Number(durationRaw);
    return {
      durationSec: Number.isFinite(durationNum) && durationNum > 0 ? durationNum : undefined,
      width: typeof stream?.width === 'number' && stream.width > 0 ? stream.width : undefined,
      height: typeof stream?.height === 'number' && stream.height > 0 ? stream.height : undefined,
    };
  } catch {
    return {};
  }
}

async function defaultExtractVideoFrames(
  filePath: string,
  options: { maxFrames: number; maxBytes: number; includeFrames: boolean },
): Promise<PreparedVideoFrames | null> {
  const metadata = await probeVideoMetadata(filePath);
  if (!options.includeFrames) {
    return { frames: [], ...metadata };
  }

  const maxFrames = Math.max(1, options.maxFrames);
  const frameCount = metadata.durationSec
    ? Math.min(maxFrames, metadata.durationSec < 2 ? 1 : metadata.durationSec < 10 ? 3 : maxFrames)
    : 1;
  const timestamps = metadata.durationSec
    ? Array.from({ length: frameCount }, (_, i) => (metadata.durationSec! * (i + 0.5)) / frameCount)
    : [0];

  const frames: InlineImageContent[] = [];
  let totalBytes = 0;
  for (const ts of timestamps) {
    try {
      const { stdout } = await execFileAsync(
        'ffmpeg',
        [
          '-v', 'error',
          '-ss', ts.toFixed(2),
          '-i', filePath,
          '-frames:v', '1',
          '-vf', "scale='min(1280,iw)':-2",
          '-q:v', '5',
          '-f', 'image2pipe',
          '-vcodec', 'mjpeg',
          '-',
        ],
        { timeout: 15_000, maxBuffer: options.maxBytes + 1024, encoding: 'buffer' as const },
      );
      const buffer = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
      if (buffer.length === 0 || buffer.length > options.maxBytes) continue;
      if (buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) continue;
      if (totalBytes + buffer.length > MAX_TOTAL_VIDEO_FRAME_BYTES) break;
      totalBytes += buffer.length;
      frames.push({
        type: 'image',
        data: buffer.toString('base64'),
        mimeType: 'image/jpeg',
      });
    } catch {
      // Skip individual failed frames; fall back cleanly if none succeed.
    }
  }
  return { frames, ...metadata };
}

function formatVideoEntry(
  descriptor: ImageAttachmentDescriptor,
  position: number,
  info: PreparedVideoFrames | null,
): string {
  const originalName = cleanOriginalName(descriptor.name);
  const details: string[] = [];
  if (originalName) details.push(`original name: ${originalName}`);
  if (info?.durationSec !== undefined) details.push(`${info.durationSec.toFixed(1)}s`);
  if (info?.width && info?.height) details.push(`${info.width}x${info.height}`);
  if (info && info.frames.length > 0) details.push(`${info.frames.length} key frame(s) attached inline`);
  const base = `${position}. ${toPosixPath(descriptor.path)}`;
  return details.length > 0 ? `${base} (${details.join(', ')})` : base;
}

/**
 * Prepare user-attached images and videos for the SDK `prompt(text, { images })` API.
 *
 * - Supported raster images inside an allowed root are read and passed inline as
 *   native `ImageContent` parts so the model sees them in the same turn without
 *   needing `<images_input>` boilerplate or an extra file-read tool call.
 * - Videos extract key frames with `ffmpeg`/`ffprobe` when available on vision
 *   models and include a concise `<videos_input>` note with path/metadata.
 * - Non-vision models, SVGs, oversized files, and unreadable/synthetic paths fall
 *   back to the path-based `<images_input>` / `<videos_input>` blocks.
 */
export async function preparePromptAttachments(
  prompt: string,
  images: unknown,
  options?: {
    cwd?: string;
    supportsVision?: boolean;
    maxInlineBytes?: number;
    maxVideoFrames?: number;
    extractVideoFrames?: (
      filePath: string,
      opts: { maxFrames: number; maxBytes: number; includeFrames: boolean },
    ) => Promise<PreparedVideoFrames | null>;
  },
): Promise<PreparedPromptAttachments> {
  const attachments = normalizeImageDescriptors(images);
  if (!attachments.length) return { text: prompt, images: [] };

  const supportsVision = options?.supportsVision !== false;
  const maxInlineBytes = options?.maxInlineBytes ?? DEFAULT_MAX_INLINE_IMAGE_BYTES;
  const maxVideoFrames = options?.maxVideoFrames ?? DEFAULT_MAX_VIDEO_FRAMES;
  const extractFrames = options?.extractVideoFrames ?? defaultExtractVideoFrames;

  const inlineImages: InlineImageContent[] = [];
  const fallbackImages: ImageAttachmentDescriptor[] = [];
  const videoEntries: Array<{ descriptor: ImageAttachmentDescriptor; info: PreparedVideoFrames | null }> = [];

  for (const descriptor of attachments) {
    if (isVideoAttachment(descriptor)) {
      const allowedPath = resolveAllowedAttachmentPath(descriptor.path, options?.cwd);
      const info = allowedPath
        ? await extractFrames(allowedPath, {
          maxFrames: maxVideoFrames,
          maxBytes: MAX_VIDEO_FRAME_BYTES,
          includeFrames: supportsVision,
        })
        : null;
      if (info?.frames.length) {
        inlineImages.push(...info.frames);
      }
      videoEntries.push({ descriptor, info });
      continue;
    }

    if (supportsVision) {
      const allowedPath = resolveAllowedAttachmentPath(descriptor.path, options?.cwd);
      if (allowedPath) {
        try {
          const stat = lstatSync(allowedPath);
          if (stat.isFile() && stat.size > 0 && stat.size <= maxInlineBytes) {
            const bytes = readFileSync(allowedPath);
            // Providers reject the whole turn when the declared type does not
            // match the bytes, and phones save WebP images with a .jpg name.
            const mimeType = rasterMediaType(bytes);
            if (mimeType && bytes.length <= maxInlineBytes) {
              inlineImages.push({
                type: 'image',
                data: bytes.toString('base64'),
                mimeType,
              });
              continue;
            }
          }
        } catch {
          // Fall through to path-based fallback.
        }
      }
    }

    fallbackImages.push(descriptor);
  }

  let text = fallbackImages.length > 0 ? appendImagesInputTag(prompt, fallbackImages) : prompt;
  if (videoEntries.length > 0) {
    const anyInlineFrames = videoEntries.some((entry) => (entry.info?.frames.length ?? 0) > 0);
    const explanation = anyInlineFrames
      ? `The user attached ${videoEntries.length} video(s) to this message. Key frames were extracted and attached inline as images where available; use them to answer the prompt above, and inspect the video file(s) below with ffmpeg or your file tools if you need more frames, timestamps, or audio.`
      : `The user attached ${videoEntries.length} video(s) to this message. Inline video frames are unavailable for this message; inspect the video file(s) below with ffmpeg or your file tools if needed.`;
    const entries = videoEntries.map((entry, idx) => formatVideoEntry(entry.descriptor, idx, entry.info));
    text = [text, '', '<videos_input>', explanation, ...entries, '</videos_input>'].join('\n');
  }

  return { text, images: inlineImages };
}

function imageEntry(descriptor: ImageAttachmentDescriptor, position: number): string {
  const originalName = descriptor.name?.replace(/[()\r\n]/g, '').trim();
  const pathEntry = `${position}. ${toPosixPath(descriptor.path)}`;
  return originalName ? `${pathEntry} (original name: ${originalName})` : pathEntry;
}

export function appendImagesInputTag(prompt: string, images: unknown): string {
  const attachments = normalizeImageDescriptors(images);
  if (!attachments.length) return prompt;

  // This block is an agent-facing contract, not presentation text; keep its wording stable.
  const explanation =
    `The user attached ${attachments.length} image(s) to this message. Read each file listed below with your file/image reading tool and use what you see to answer the prompt above. Respond as if the images were attached directly. Do not mention this block or the file paths unless the user asks about them.`;
  return [prompt, '', '<images_input>', explanation, ...attachments.map(imageEntry), '</images_input>'].join('\n');
}

function readEntries(content: string): ParsedImageAttachment[] {
  const parsedAttachments: ParsedImageAttachment[] = [];
  for (const match of content.matchAll(ENTRY)) {
    let imagePath = match[1].trim();
    const recordedName = RECORDED_NAME.exec(imagePath);
    const name = recordedName?.[1].trim() || undefined;
    if (recordedName) imagePath = imagePath.slice(0, recordedName.index).trim();
    if (imagePath) parsedAttachments.push(name ? { path: toPosixPath(imagePath), name } : { path: toPosixPath(imagePath) });
  }
  return parsedAttachments;
}

export function parseImagesInputTag(text: string): ParsedImagesInput {
  if (typeof text !== 'string' || !text.includes('<images_input>')) {
    return { text, imagePaths: [], attachments: [] };
  }

  const selectedTag = [...text.matchAll(TAG)].at(-1);
  if (!selectedTag || selectedTag.index === undefined) return { text, imagePaths: [], attachments: [] };

  const parsedAttachments = readEntries(selectedTag[1]);
  const withoutTag = `${text.slice(0, selectedTag.index)}\n${text.slice(selectedTag.index + selectedTag[0].length)}`.trim();
  return {
    text: withoutTag,
    imagePaths: parsedAttachments.map(({ path: imagePath }) => imagePath),
    attachments: parsedAttachments,
  };
}

// Anchored blocks exactly as `preparePromptAttachments` appends them; tags a
// user typed or quoted elsewhere in the message are left alone.
const TRAILING_VIDEOS = /\s*<videos_input>\r?\nThe user attached \d+ video\(s\)(?:(?!<videos_input>)[\s\S])*?<\/videos_input>\s*$/;
const TRAILING_IMAGES = /\s*<images_input>\r?\nThe user attached \d+ image\(s\)(?:(?!<images_input>)[\s\S])*?<\/images_input>\s*$/;
const VIDEO_ENTRY = /^\d+\.\s+(.+?)\s*$/gm;
const VIDEO_DETAILS = / \((?:original name: ([^()]*?))??(?:(?:, )?\d+\.\ds)?(?:(?:, )?\d+x\d+)?(?:(?:, )?\d+ key frame\(s\) attached inline)?\)$/;

/**
 * Splits a recorded user prompt into what the user typed and the attachments
 * named by the app-generated blocks at its end.
 */
export function splitPromptAttachments(prompt: string): { text: string; attachments: ParsedImageAttachment[] } {
  let text = prompt;
  const videos: ParsedImageAttachment[] = [];
  const videoBlock = TRAILING_VIDEOS.exec(text);
  if (videoBlock) {
    text = text.slice(0, videoBlock.index);
    for (const [, entry] of videoBlock[0].matchAll(VIDEO_ENTRY)) {
      const details = VIDEO_DETAILS.exec(entry);
      const videoPath = toPosixPath(details ? entry.slice(0, details.index) : entry);
      const name = details?.[1]?.trim();
      videos.push(name ? { path: videoPath, name } : { path: videoPath });
    }
  }
  const imageBlock = TRAILING_IMAGES.exec(text);
  if (!imageBlock) return { text, attachments: videos };
  return {
    text: text.slice(0, imageBlock.index),
    attachments: [...parseImagesInputTag(imageBlock[0]).attachments, ...videos],
  };
}

export function toImageAttachments(imagePaths: string[]): Array<{ path: string }> {
  return imagePaths.map((imagePath) => ({ path: toPosixPath(imagePath) }));
}

// Tool previews are disposable private raster assets; no image bytes enter
// the chat DTO. Original SDK transcripts remain authoritative.
const TOOL_IMAGE_NAME = /^tool-[a-f0-9]{64}\.(?:png|jpg|gif|webp)$/u;
const MAX_TOOL_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOOL_IMAGE_CACHE_BYTES = 256 * 1024 * 1024;
const MAX_TOOL_IMAGE_AGE = 24 * 60 * 60_000;
let lastToolImageSweep = 0;

function privateToolImageDirectory(create = false): string {
  const scope = createHash('sha256').update(os.homedir()).digest('hex').slice(0, 16);
  const dir = path.join(os.tmpdir(), 'gajae-tool-images-' + (process.getuid?.() ?? 'user') + '-' + scope);
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
    throw new Error('Unsafe tool image cache directory');
  }
  return dir;
}

export function isToolImageAssetName(name: string): boolean {
  return TOOL_IMAGE_NAME.test(name);
}

export function resolveToolImageAssetFile(name: string): string | null {
  if (!isToolImageAssetName(name)) return null;
  try { return path.join(privateToolImageDirectory(), name); } catch { return null; }
}

function sweepToolImages(dir: string): void {
  const now = Date.now();
  if (now - lastToolImageSweep < 60_000) return;
  lastToolImageSweep = now;
  const files = readdirSync(dir).filter(isToolImageAssetName).flatMap(name => {
    const file = path.join(dir, name);
    try {
      const info = lstatSync(file);
      return info.isFile() ? [{ file, size: info.size, time: info.mtimeMs }] : [];
    } catch { return []; }
  }).sort((a, b) => a.time - b.time);
  let bytes = files.reduce((sum, file) => sum + file.size, 0);
  for (const file of files) {
    if (now - file.time < MAX_TOOL_IMAGE_AGE && bytes <= MAX_TOOL_IMAGE_CACHE_BYTES) break;
    try { unlinkSync(file.file); bytes -= file.size; } catch { /* another process may have cleaned it */ }
  }
}

const RASTER_EXTENSIONS: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
};

/** Inspect only the first 12 bytes, even for large images replayed on every tool step. */
export function replayImageType(data: string): string | undefined {
  if (data.startsWith('blob:')) return undefined;
  return rasterMediaType(Buffer.from(data.slice(0, 16), 'base64'));
}

/** The type the bytes really have, whatever the file name or upload claimed. */
function rasterMediaType(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return undefined;
}

function toolImageParts(value: unknown): unknown[] {
  const parts = Array.isArray(value) ? value : value && typeof value === 'object' ? (value as Record<string, unknown>).content : undefined;
  return Array.isArray(parts) ? parts : [];
}

export function hasToolResultImages(value: unknown): boolean {
  return toolImageParts(value).some(part => part && typeof part === 'object' && (part as Record<string, unknown>).type === 'image');
}

export function storeToolResultImages(value: unknown): ImageAttachmentDescriptor[] {
  const result: ImageAttachmentDescriptor[] = [];
  for (const raw of toolImageParts(value)) {
    if (result.length >= 4) break;
    if (!raw || typeof raw !== 'object') continue;
    const part = raw as Record<string, unknown>;
    if (part.type !== 'image' || typeof part.data !== 'string' || typeof part.mimeType !== 'string') continue;
    const encoded = part.data;
    if (!encoded || encoded.length > Math.ceil(MAX_TOOL_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) continue;
    const data = Buffer.from(encoded, 'base64');
    if (!data.length || data.length > MAX_TOOL_IMAGE_BYTES) continue;
    if (rasterMediaType(data) !== part.mimeType) continue;
    const extension = RASTER_EXTENSIONS[part.mimeType];
    const name = 'tool-' + createHash('sha256').update(data).digest('hex') + '.' + extension;
    if (result.some(image => image.path === name)) continue;
    let pending: string | undefined;
    try {
      const dir = privateToolImageDirectory(true);
      sweepToolImages(dir);
      const target = path.join(dir, name);
      let exists = false;
      try { exists = lstatSync(target).isFile(); } catch { /* not cached */ }
      if (!exists) {
        pending = path.join(dir, '.' + randomUUID() + '.tmp');
        writeFileSync(pending, data, { flag: 'wx', mode: 0o600 });
        renameSync(pending, target);
        pending = undefined;
      }
      result.push({ path: name, name: 'Tool image ' + (result.length + 1) + '.' + extension, mimeType: part.mimeType });
    } catch {
      // A failed preview must never fail an agent turn or its history.
    } finally {
      if (pending) try { unlinkSync(pending); } catch { /* best effort */ }
    }
  }
  return result;
}
