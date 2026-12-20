import { randomUUID } from 'node:crypto';
import fs, { constants, promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { finished, pipeline } from 'node:stream/promises';

import express from 'express';
import mime from 'mime-types';
import multer from 'multer';

import {
  buildStoredImageRecords, ensureImageAssetsDir,
  isAllowedImageMimeType, resolveImageAssetFile,
} from '@/modules/assets/services/image-assets.service.js';
import { asyncHandler, routeParam } from '@/shared/utils.js';

export const MAX_ASSET_UPLOAD_BYTES = 500 * 1024 * 1024;

const UNSAFE_EXTENSIONS = new Set(['.html', '.htm', '.xhtml', '.svg']);

function generatedFilename(mimeType: string, originalname?: string): string {
  // The original extension is untrusted: an allowed image MIME with an HTML
  // filename must never become an executable document on the app's origin.
  if (isAllowedImageMimeType(mimeType)) {
    return `${randomUUID()}.${mime.extension(mimeType)}`;
  }
  const originalExt = typeof originalname === 'string' ? path.extname(originalname).toLowerCase() : '';
  if (/^\.[a-z0-9]{1,10}$/i.test(originalExt) && !UNSAFE_EXTENSIONS.has(originalExt)) {
    return `${randomUUID()}${originalExt}`;
  }
  const mimeExt = mime.extension(mimeType);
  const safeMimeExt = typeof mimeExt === 'string' && !UNSAFE_EXTENSIONS.has(`.${mimeExt.toLowerCase()}`) ? mimeExt : 'bin';
  return `${randomUUID()}.${safeMimeExt}`;
}

async function receiveImages(request: express.Request, response: express.Response, maxFileSizeBytes = MAX_ASSET_UPLOAD_BYTES): Promise<void> {
  const operations: Promise<unknown>[] = [];
  const writes = new Map<string, Promise<Partial<Express.Multer.File>>>();
  const created = new Set<string>();
  const remove = async (filename: string): Promise<void> => {
    // Multer can request removal while an aborted write is still closing.
    await writes.get(filename)?.catch(() => {});
    // A failed exclusive open (including an existing symlink) never grants
    // ownership of that pathname. Only remove files this request created.
    if (!created.has(filename)) return;
    await fsPromises.unlink(filename).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    created.delete(filename);
  };
  const upload = multer({
    // Use Multer's storage extension point so the handler owns the actual file
    // pipeline. diskStorage calls back on finish (before descriptor close), and
    // Multer's request-abort path can call next before pending storage callbacks.
    storage: {
      _handleFile: (_request, file, done) => {
        const write: Promise<Partial<Express.Multer.File>> = Promise.resolve().then(async () => {
          const destination = await ensureImageAssetsDir();
          if (request.aborted || file.stream.destroyed) throw new Error('Request aborted');
          const filename = generatedFilename(file.mimetype, file.originalname);
          const target = path.join(destination, filename);
          file.path = target;
          writes.set(target, write);
          const output = fs.createWriteStream(target, { flags: 'wx', mode: 0o600 });
          output.once('open', () => created.add(target));
          await pipeline(file.stream, output);
          return { destination, filename, path: target, size: output.bytesWritten };
        });
        operations.push(write.then((info) => done(null, info), (error: Error) => done(error)));
      },
      _removeFile: (_request, file, done) => {
        operations.push(remove(file.path).then(() => {
          delete (file as Partial<Express.Multer.File>).destination;
          delete (file as Partial<Express.Multer.File>).filename;
          delete (file as Partial<Express.Multer.File>).path;
          done(null);
        }, (error: Error) => done(error)));
      },
    },
    limits: { files: 5, fileSize: maxFileSizeBytes },
  });
  const failure = await new Promise<unknown>((resolve) => upload.array('images', 5)(request, response, resolve)).catch((error: unknown) => error);
  const storageFailures: unknown[] = [];
  // Storage completion can schedule removal. Include operations added while a
  // previous batch is settling; do not use the response finish/close as a lease.
  for (let settled = 0; settled < operations.length;) {
    const batch = operations.slice(settled);
    settled += batch.length;
    const results = await Promise.allSettled(batch);
    for (const result of results) if (result.status === 'rejected') storageFailures.push(result.reason);
  }
  if (failure || request.aborted || storageFailures.length) {
    // Abort may bypass Multer's pending-file list. All writers are closed now;
    // remove late/partially written files before returning the upload failure.
    const cleanup = await Promise.allSettled([...created].map((filename) => remove(filename)));
    for (const result of cleanup) {
      if (result.status === 'rejected') console.error('Failed to clean up upload:', result.reason);
    }
    throw failure || storageFailures[0] || new Error('Request aborted');
  }
}

const CHUNK_UPLOAD_TTL_MS = 30 * 60 * 1000;

type PendingChunkUpload = {
  tempPath: string;
  name: string;
  mimeType: string;
  expectedSize: number;
  receivedRanges: Map<number, number>;
  activeWriters: number;
  aborted: boolean;
  createdAt: number;
};

function hasCompleteUploadCoverage(ranges: Map<number, number>, expectedSize: number): boolean {
  const sorted = [...ranges.entries()].sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  for (const [offset, length] of sorted) {
    if (offset > cursor) return false;
    cursor = Math.max(cursor, offset + length);
  }
  return cursor === expectedSize;
}

function sumReceivedBytes(ranges: Map<number, number>): number {
  let total = 0;
  for (const length of ranges.values()) total += length;
  return total;
}

async function writeChunkStreamToFile(
  stream: NodeJS.ReadableStream,
  targetPath: string,
  offset: number,
  maxBytes: number,
  request: express.Request,
): Promise<number> {
  let written = 0;
  const output = fs.createWriteStream(targetPath, { flags: 'r+', start: offset, mode: 0o600 });
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      stream.unpipe(output);
      output.destroy();
      reject(err);
    };
    stream.on('data', (chunk: Buffer) => {
      written += chunk.length;
      if (written > maxBytes) {
        fail(new Error('Uploaded data exceeds declared file size'));
      }
    });
    request.on('aborted', () => fail(new Error('Request aborted')));
    stream.on('error', fail);
    output.on('error', fail);
    output.on('close', () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    });
    stream.pipe(output);
  });
  return written;
}

export function createAssetsRouter(maxFileSizeBytes = MAX_ASSET_UPLOAD_BYTES): express.Router {
  const assetsRouter = express.Router();
  const pendingUploads = new Map<string, PendingChunkUpload>();

  const sweepExpiredUploads = async (): Promise<void> => {
    const cutoff = Date.now() - CHUNK_UPLOAD_TTL_MS;
    for (const [id, entry] of pendingUploads) {
      if (entry.activeWriters > 0 || entry.createdAt >= cutoff) continue;
      pendingUploads.delete(id);
      await fsPromises.unlink(entry.tempPath).catch(() => {});
    }
  };

  assetsRouter.post('/uploads/init', asyncHandler(async (request, response) => {
    await sweepExpiredUploads();
    const body = (request.body ?? {}) as { name?: unknown; mimeType?: unknown; size?: unknown };
    const name = typeof body.name === 'string' && body.name.trim() ? path.basename(body.name.trim()) : 'attachment';
    const mimeType = typeof body.mimeType === 'string' && body.mimeType.trim() ? body.mimeType.trim() : 'application/octet-stream';
    const size = typeof body.size === 'number' ? body.size : Number(body.size);
    if (!Number.isSafeInteger(size) || size <= 0) {
      response.status(400).json({ error: 'Invalid file size' });
      return;
    }
    if (size > maxFileSizeBytes) {
      response.status(400).json({ error: `File exceeds ${Math.round(maxFileSizeBytes / (1024 * 1024))} MB limit` });
      return;
    }
    const destination = await ensureImageAssetsDir();
    const uploadId = randomUUID();
    const tempPath = path.join(destination, `.upload-${uploadId}.part`);
    const handle = await fsPromises.open(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    await handle.close();
    pendingUploads.set(uploadId, {
      tempPath,
      name,
      mimeType,
      expectedSize: size,
      receivedRanges: new Map(),
      activeWriters: 0,
      aborted: false,
      createdAt: Date.now(),
    });
    response.json({ uploadId });
  }));

  assetsRouter.post('/uploads/:uploadId/chunk', asyncHandler(async (request, response) => {
    const uploadId = routeParam(request.params.uploadId);
    const entry = pendingUploads.get(uploadId);
    if (!entry || entry.aborted) {
      response.status(404).json({ error: 'Upload session not found' });
      return;
    }
    const rawOffset = request.query.offset;
    const offset = rawOffset === undefined ? sumReceivedBytes(entry.receivedRanges) : Number(rawOffset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= entry.expectedSize) {
      response.status(400).json({ error: 'Invalid chunk offset' });
      return;
    }
    const remainingBudget = Math.min(entry.expectedSize - offset, maxFileSizeBytes - offset);
    entry.activeWriters += 1;
    let written = 0;
    try {
      const contentType = String(request.headers['content-type'] || '');
      if (contentType.includes('multipart/form-data')) {
        let receivedBytes = 0;
        const chunkUpload = multer({
          storage: {
            _handleFile: (_req, file, done) => {
              writeChunkStreamToFile(file.stream, entry.tempPath, offset, remainingBudget, request)
                .then((bytes) => {
                  receivedBytes = bytes;
                  done(null, { size: bytes });
                }, (error: Error) => done(error));
            },
            _removeFile: (_req, _file, done) => done(null),
          },
          limits: { files: 1, fileSize: remainingBudget },
        });
        const failure = await new Promise<unknown>((resolve) => chunkUpload.single('chunk')(request, response, resolve))
          .catch((error: unknown) => error);
        if (failure) throw failure;
        if (!request.file || receivedBytes <= 0) throw new Error('No chunk provided');
        written = receivedBytes;
      } else {
        written = await writeChunkStreamToFile(request, entry.tempPath, offset, remainingBudget, request);
        if (written <= 0) throw new Error('No chunk provided');
      }
      if (entry.aborted) throw new Error('Upload aborted');
      entry.receivedRanges.set(offset, written);
      response.json({ receivedBytes: sumReceivedBytes(entry.receivedRanges) });
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : 'Chunk upload failed';
      response.status(400).json({ error });
    } finally {
      entry.activeWriters -= 1;
      if (entry.aborted && entry.activeWriters === 0) {
        await fsPromises.unlink(entry.tempPath).catch(() => {});
      }
    }
  }));

  assetsRouter.post('/uploads/:uploadId/complete', asyncHandler(async (request, response) => {
    const uploadId = routeParam(request.params.uploadId);
    const entry = pendingUploads.get(uploadId);
    if (!entry || entry.aborted) {
      response.status(404).json({ error: 'Upload session not found' });
      return;
    }
    if (entry.activeWriters > 0) {
      response.status(409).json({ error: 'Chunk upload still in progress' });
      return;
    }
    pendingUploads.delete(uploadId);
    if (!hasCompleteUploadCoverage(entry.receivedRanges, entry.expectedSize)) {
      await fsPromises.unlink(entry.tempPath).catch(() => {});
      response.status(400).json({ error: 'Incomplete upload' });
      return;
    }
    const destination = await ensureImageAssetsDir();
    const filename = generatedFilename(entry.mimeType, entry.name);
    const target = path.join(destination, filename);
    await fsPromises.rename(entry.tempPath, target);
    const [image] = buildStoredImageRecords([{
      originalname: entry.name,
      filename,
      size: entry.expectedSize,
      mimetype: entry.mimeType,
    }]);
    response.json({ image });
  }));

  assetsRouter.delete('/uploads/:uploadId', asyncHandler(async (request, response) => {
    const uploadId = routeParam(request.params.uploadId);
    const entry = pendingUploads.get(uploadId);
    if (entry) {
      entry.aborted = true;
      pendingUploads.delete(uploadId);
      if (entry.activeWriters === 0) {
        await fsPromises.unlink(entry.tempPath).catch(() => {});
      }
    }
    response.status(204).end();
  }));

  assetsRouter.post('/images', asyncHandler(async (request, response) => {
    try {
      await receiveImages(request, response, maxFileSizeBytes);
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : 'Upload failed';
      response.status(400).json({ error });
      return;
    }

    const files = Array.isArray(request.files) ? request.files : [];
    if (!files.length) {
      response.status(400).json({ error: 'No files provided' });
      return;
    }
    response.json({ images: buildStoredImageRecords(files) });
  }));

  assetsRouter.get('/images/:filename', asyncHandler(async (request, response) => {
  const filename = resolveImageAssetFile(routeParam(request.params.filename));
  if (filename === null) {
    response.status(400).json({ error: 'Invalid asset filename' });
    return;
  }

  let asset;
  try {
    // Reject non-files before opening (including FIFOs), then verify the opened
    // descriptor. O_NOFOLLOW also closes a final-component symlink swap race.
    if (!(await fsPromises.lstat(filename)).isFile()) {
      response.status(404).json({ error: 'Asset not found' });
      return;
    }
    asset = await fsPromises.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    if (!(await asset.stat()).isFile()) {
      await asset.close();
      response.status(404).json({ error: 'Asset not found' });
      return;
    }
  } catch {
    await asset?.close().catch(() => {});
    response.status(404).json({ error: 'Asset not found' });
    return;
  }

  try {
    const detectedType = mime.lookup(filename);
    const contentType = detectedType && isAllowedImageMimeType(detectedType) ? detectedType : 'application/octet-stream';
    response.setHeader('Content-Type', contentType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (contentType === 'image/svg+xml' || contentType === 'application/octet-stream') {
      response.setHeader('Content-Disposition', 'attachment');
    }

    const assetStream = asset.createReadStream();
    const sourceClosed = new Promise<void>((resolve) => assetStream.once('close', resolve));
    const stopSource = () => { assetStream.destroy(); };
    const reportError = (failure: Error) => {
      console.error('Error streaming asset:', failure);
      if (response.destroyed) return;
      if (!response.headersSent) response.status(500).json({ error: 'Error reading asset' });
      else response.destroy();
    };
    assetStream.on('error', reportError);
    response.once('close', stopSource);
    const responseDone = finished(response, { cleanup: true }).catch(stopSource);
    try {
      if (response.destroyed) stopSource();
      else assetStream.pipe(response);
      await Promise.all([sourceClosed, responseDone]);
    } catch (error) {
      response.destroy(error instanceof Error ? error : new Error('Error reading asset'));
      throw error;
    } finally {
      stopSource();
      await Promise.all([sourceClosed, responseDone]);
      response.off('close', stopSource);
      assetStream.off('error', reportError);
    }
  } finally {
    // Source close, not response finish, establishes descriptor cleanup.
    await asset.close();
  }
  }));

  return assetsRouter;
}

export default createAssetsRouter();
