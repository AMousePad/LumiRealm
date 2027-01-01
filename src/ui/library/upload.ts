import * as tus from 'tus-js-client';
import type { FrontendLogger } from '../../log/frontend-log.js';

const ENDPOINT = '/api/v1/spindle-uploads';
const CHUNK_BYTES = 16 * 1024 * 1024;
const BROKEN_RESUME = 'The server cannot resume this upload. Select the file again to restart from the beginning.';
const NO_UPLOAD_ID = 'Upload finished but no id was returned';

export const errMsg = (err: unknown): string => err instanceof Error ? err.message : String(err);

export function tusOptions(fileName: string, metadata: Record<string, string> = {}) {
  return {
    endpoint: ENDPOINT,
    chunkSize: CHUNK_BYTES,
    removeFingerprintOnSuccess: true,
    metadata: { filename: fileName, extension: 'lumirealm', ...metadata },
  };
}

export function uploadIdFromUrl(url: string | null | undefined): string {
  return (url ?? '').split('/').filter(Boolean).pop() ?? '';
}

export async function forgetResume(url: string): Promise<void> {
  const storage = tus.defaultOptions.urlStorage;
  for (const saved of await storage.findAllUploads()) {
    if (saved.uploadUrl === url) await storage.removeUpload(saved.urlStorageKey);
  }
}

// The host can answer a resume probe with 200 and no offset. Retrying that never recovers.
function isBrokenResume(err: unknown): boolean {
  if (!(err instanceof tus.DetailedError)) return false;
  const response = err.originalResponse;
  if (err.originalRequest.getMethod() !== 'HEAD' || response?.getStatus() !== 200) return false;
  return ['Upload-Offset', 'Upload-Length'].some(name => Number.isNaN(Number.parseInt(response.getHeader(name) ?? '', 10)));
}

export interface UploadEvents {
  /** Reports `total` of `total` only once the host has confirmed the whole file. */
  onProgress(sent: number, total: number): void;
  onDone(uploadId: string): void;
  onFail(message: string): void;
}

export interface UploadJob {
  /** Ends the transfer without further events. Returns the upload URL when the host already created one. */
  stop(): string | null;
}

export function startUpload(file: File, metadata: Record<string, string>, events: UploadEvents, log: FrontendLogger): UploadJob {
  let stopped = false;
  const total = Math.max(1, file.size);

  async function fail(err: unknown): Promise<void> {
    let message = `Upload failed: ${errMsg(err)}`;
    if (isBrokenResume(err) && upload.url) {
      try {
        await forgetResume(upload.url);
        message = BROKEN_RESUME;
      } catch (cleanupErr) {
        message += ` Could not clear the saved upload: ${errMsg(cleanupErr)}`;
      }
    }
    if (!stopped) events.onFail(message);
  }

  const upload = new tus.Upload(file, {
    ...tusOptions(file.name, metadata),
    retryDelays: [0, 1000, 3000, 5000, 10000],
    onShouldRetry: (err, attempt, options) => !isBrokenResume(err) && (tus.defaultOptions.onShouldRetry?.(err, attempt, options) ?? true),
    onProgress: sent => { if (!stopped) events.onProgress(Math.min(sent, total - 1), total); },
    onError: err => { if (!stopped) void fail(err); },
    onSuccess: () => {
      if (stopped) return;
      const uploadId = uploadIdFromUrl(upload.url);
      if (!uploadId) { events.onFail(NO_UPLOAD_ID); return; }
      events.onProgress(total, total);
      events.onDone(uploadId);
    },
  });

  void (async () => {
    try {
      const [previous] = await upload.findPreviousUploads();
      if (previous) upload.resumeFromPreviousUpload(previous);
    } catch (err) {
      log.warn('upload: could not look for an earlier upload, starting over', err);
    }
    if (stopped) return;
    upload.start();
  })();

  return {
    stop() {
      stopped = true;
      // Passing true would send a DELETE, which the host does not support.
      void upload.abort(false);
      return upload.url;
    },
  };
}
