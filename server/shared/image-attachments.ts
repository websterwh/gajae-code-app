import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type ImageAttachmentDescriptor = { path: string; name?: string; mimeType?: string };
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
  return descriptor.mimeType || MEDIA_TYPES[extension] || null;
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

function rasterExtension(data: Buffer, mime: unknown): string | undefined {
  if (mime === 'image/png' && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (mime === 'image/jpeg' && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'jpg';
  if (mime === 'image/gif' && ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii'))) return 'gif';
  if (mime === 'image/webp' && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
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
    const extension = rasterExtension(data, part.mimeType);
    if (!extension) continue;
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
