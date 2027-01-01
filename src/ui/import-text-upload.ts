import * as tus from 'tus-js-client';
import type { FrontendToBackend } from '../types/messages.js';
import { tusOptions, uploadIdFromUrl } from './library/upload.js';

// The host silently drops a single backend message over 4 MB, so larger files go through the upload endpoint.
const SINGLE_MAX_BYTES = 1_000_000;

export interface ImportTextArgs {
  readonly kind: 'lorebook' | 'regex';
  readonly text: string;
  readonly filename?: string;
  readonly characterId: string | null;
  readonly onUploadProgress?: () => void;
  /** Stops an upload that is still running, after which nothing is sent. */
  readonly signal?: AbortSignal;
}

export type TusUploader = (bytes: Uint8Array, fileName: string, watch: Pick<ImportTextArgs, 'onUploadProgress' | 'signal'>) => Promise<string>;

const tusUploadBytes: TusUploader = (bytes, fileName, { onUploadProgress, signal }) => {
  return new Promise<string>((resolve, reject) => {
    const upload = new tus.Upload(new Blob([bytes as unknown as BlobPart]), {
      ...tusOptions(fileName),
      retryDelays: [0, 1000, 3000, 5000],
      storeFingerprintForResuming: false,
      onProgress: () => onUploadProgress?.(),
      onError: reject,
      onSuccess: () => {
        const id = uploadIdFromUrl(upload.url);
        if (id) resolve(id);
        else reject(new Error('upload finished but no id was returned'));
      },
    });
    signal?.addEventListener('abort', () => {
      void upload.abort(false);
      reject(new Error('upload stopped'));
    }, { once: true });
    upload.start();
  });
};

export async function sendImportText(
  send: (msg: FrontendToBackend) => void,
  args: ImportTextArgs,
  uploadBytes: TusUploader = tusUploadBytes,
): Promise<{ chunked: boolean }> {
  const { kind, text, characterId } = args;
  const filename = args.filename ? { filename: args.filename } : {};
  const encoded = new TextEncoder().encode(text);

  if (encoded.byteLength <= SINGLE_MAX_BYTES) {
    send({ type: kind === 'lorebook' ? 'import_lorebook' : 'import_regex', characterId, json: text, ...filename });
    return { chunked: false };
  }

  const uploadId = await uploadBytes(encoded, args.filename ?? `${kind}.json`, args);
  send({ type: 'import_text_from_upload', uploadId, kind, characterId, ...filename });
  return { chunked: true };
}
