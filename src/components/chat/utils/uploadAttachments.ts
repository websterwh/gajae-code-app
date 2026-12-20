import { authenticatedFetch } from '../../../utils/api';

export const CHUNK_SIZE_BYTES = 25 * 1024 * 1024;

export type UploadProgressCallback = (file: File, percent: number) => void;

function parseUploadError(raw: string, status: number, statusText: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
  } catch {
    // Non-JSON responses (for example HTML 413/502 proxy errors) fall through to status text.
  }
  const suffix = statusText?.trim() ? ` ${statusText.trim()}` : '';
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
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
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
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.responseText);
      } else {
        reject(new Error(parseUploadError(xhr.responseText, xhr.status, xhr.statusText)));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.onabort = () => reject(new Error('Upload aborted'));
    xhr.send(body);
  });
}

async function uploadChunkedFile(file: File, onProgress?: UploadProgressCallback): Promise<unknown> {
  onProgress?.(file, 0);
  const initResponse = await authenticatedFetch('/api/assets/uploads/init', {
    method: 'POST',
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
  try {
    for (let offset = 0; offset < file.size; offset += CHUNK_SIZE_BYTES) {
      const end = Math.min(offset + CHUNK_SIZE_BYTES, file.size);
      const slice = file.slice(offset, end);
      await sendXhr(
        `/api/assets/uploads/${encodeURIComponent(uploadId)}/chunk`,
        slice,
        { 'Content-Type': 'application/octet-stream' },
        (loaded) => {
          const percent = Math.min(99, Math.round(((offset + loaded) / file.size) * 100));
          onProgress?.(file, percent);
        },
      );
    }
    const completeResponse = await authenticatedFetch(`/api/assets/uploads/${encodeURIComponent(uploadId)}/complete`, {
      method: 'POST',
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
  }
}

async function uploadDirectFile(file: File, onProgress?: UploadProgressCallback): Promise<unknown> {
  onProgress?.(file, 0);
  const body = new FormData();
  body.append('images', file);
  const raw = await sendXhr('/api/assets/images', body, {}, (loaded, total) => {
    const percent = Math.min(99, Math.round((loaded / total) * 100));
    onProgress?.(file, percent);
  });
  const parsed = JSON.parse(raw) as { images?: unknown[] };
  onProgress?.(file, 100);
  return parsed.images?.[0];
}

export async function uploadAttachmentFiles(
  files: File[],
  onProgress?: UploadProgressCallback,
): Promise<unknown[]> {
  if (!files.length) return [];

  if (shouldUseXhr()) {
    const uploaded: unknown[] = [];
    for (const file of files) {
      const record = file.size > CHUNK_SIZE_BYTES
        ? await uploadChunkedFile(file, onProgress)
        : await uploadDirectFile(file, onProgress);
      uploaded.push(record);
    }
    return uploaded;
  }

  for (const file of files) onProgress?.(file, 0);
  const body = new FormData();
  files.forEach((file) => body.append('images', file));
  const response = await authenticatedFetch('/api/assets/images', { method: 'POST', headers: {}, body });
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    throw new Error(parseUploadError(raw, response.status, response.statusText));
  }
  const result = (await response.json()) as { images: unknown[] };
  for (const file of files) onProgress?.(file, 100);
  return result.images;
}
