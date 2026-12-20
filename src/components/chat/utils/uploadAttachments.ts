import { authenticatedFetch } from '../../../utils/api';

export const CHUNK_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_PARALLEL_CHUNKS = 4;

export type UploadProgressCallback = (file: File, percent: number) => void;

function parseUploadError(raw: string, status: number, statusText: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
  } catch {
    // Non-JSON responses (for example HTML 403/413/502 proxy errors) fall through.
  }
  const titleMatch = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(raw);
  const htmlTitle = titleMatch?.[1]?.replace(/\s+/g, ' ').trim();
  const suffix = statusText?.trim() ? ` ${statusText.trim()}` : htmlTitle ? ` (${htmlTitle})` : '';
  return status > 0 ? `HTTP ${status}${suffix}` : 'Network error during upload';
}

function shouldUseXhr(): boolean {
  return typeof XMLHttpRequest !== 'undefined'
    && typeof globalThis.fetch === 'function'
    && globalThis.fetch.toString().includes('[native code]');
}

function sendXhr(
  url: string,
  body: Document | XMLHttpRequestBodyInit,
  headers: Record<string, string>,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload aborted', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    xhr.open('POST', url, true);
    xhr.withCredentials = true;
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }
    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(event.loaded, event.total);
        }
      };
    }
    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.responseText);
      } else {
        reject(new Error(parseUploadError(xhr.responseText, xhr.status, xhr.statusText)));
      }
    };
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Network error during upload'));
    };
    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    xhr.send(body);
  });
}

async function uploadChunkedFile(
  file: File,
  onProgress?: UploadProgressCallback,
  signal?: AbortSignal,
): Promise<unknown> {
  onProgress?.(file, 0);
  const initResponse = await authenticatedFetch('/api/assets/uploads/init', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
    }),
  });
  if (!initResponse.ok) {
    throw new Error(parseUploadError(await initResponse.text(), initResponse.status, initResponse.statusText));
  }
  const { uploadId } = (await initResponse.json()) as { uploadId: string };
  const chunkController = new AbortController();
  const forwardAbort = () => chunkController.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  const offsets: number[] = [];
  for (let offset = 0; offset < file.size; offset += CHUNK_SIZE_BYTES) {
    offsets.push(offset);
  }
  const loadedPerChunk = new Map<number, number>();
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < offsets.length) {
      if (chunkController.signal.aborted) return;
      const offset = offsets[nextIndex++];
      const end = Math.min(offset + CHUNK_SIZE_BYTES, file.size);
      const chunkLength = end - offset;
      const form = new FormData();
      form.append('chunk', file.slice(offset, end), 'chunk.bin');
      await sendXhr(
        `/api/assets/uploads/${encodeURIComponent(uploadId)}/chunk?offset=${offset}`,
        form,
        {},
        (loaded, total) => {
          const scaled = total > 0 ? Math.round((loaded / total) * chunkLength) : loaded;
          loadedPerChunk.set(offset, Math.min(chunkLength, scaled));
          let totalLoaded = 0;
          for (const bytes of loadedPerChunk.values()) totalLoaded += bytes;
          const percent = Math.min(99, Math.round((totalLoaded / file.size) * 100));
          onProgress?.(file, percent);
        },
        chunkController.signal,
      );
      loadedPerChunk.set(offset, chunkLength);
    }
  };

  try {
    const workerCount = Math.min(MAX_PARALLEL_CHUNKS, offsets.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker())).catch((error) => {
      chunkController.abort();
      throw error;
    });
    const completeResponse = await authenticatedFetch(`/api/assets/uploads/${encodeURIComponent(uploadId)}/complete`, {
      method: 'POST',
      signal,
    });
    if (!completeResponse.ok) {
      throw new Error(parseUploadError(await completeResponse.text(), completeResponse.status, completeResponse.statusText));
    }
    const result = (await completeResponse.json()) as { image: unknown };
    onProgress?.(file, 100);
    return result.image;
  } catch (error) {
    void authenticatedFetch(`/api/assets/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', forwardAbort);
  }
}

async function uploadDirectFile(
  file: File,
  onProgress?: UploadProgressCallback,
  signal?: AbortSignal,
): Promise<unknown> {
  onProgress?.(file, 0);
  const body = new FormData();
  body.append('images', file);
  const raw = await sendXhr('/api/assets/images', body, {}, (loaded, total) => {
    const percent = Math.min(99, Math.round((loaded / total) * 100));
    onProgress?.(file, percent);
  }, signal);
  const parsed = JSON.parse(raw) as { images?: unknown[] };
  onProgress?.(file, 100);
  return parsed.images?.[0];
}

export async function uploadAttachmentFile(
  file: File,
  onProgress?: UploadProgressCallback,
  signal?: AbortSignal,
): Promise<unknown> {
  if (shouldUseXhr()) {
    return file.size > CHUNK_SIZE_BYTES
      ? uploadChunkedFile(file, onProgress, signal)
      : uploadDirectFile(file, onProgress, signal);
  }

  onProgress?.(file, 0);
  const body = new FormData();
  body.append('images', file);
  const response = await authenticatedFetch('/api/assets/images', { method: 'POST', headers: {}, body, signal });
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    throw new Error(parseUploadError(raw, response.status, response.statusText));
  }
  const result = (await response.json()) as { images?: unknown[] };
  onProgress?.(file, 100);
  return result.images?.[0];
}

export async function uploadAttachmentFiles(
  files: File[],
  onProgress?: UploadProgressCallback,
  signal?: AbortSignal,
): Promise<unknown[]> {
  if (!files.length) return [];
  return Promise.all(files.map((file) => uploadAttachmentFile(file, onProgress, signal)));
}
