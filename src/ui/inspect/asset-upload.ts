import type { FrontendToBackend } from '../../types/messages.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import { uploadImageFile } from '../../host-services/client.js';
import { splitFileName, uniqueName, type UploadFailure } from './asset-model.js';
import { reasonOf } from './source.js';

const MAX_MB = 50;
const MAX_BYTES = MAX_MB * 1024 * 1024;
const PARALLEL = 6;

type NewAsset = Extract<FrontendToBackend, { type: 'add_assets' }>['entries'][number];

export interface UploadOutcome {
  readonly entries: readonly NewAsset[];
  readonly failures: readonly UploadFailure[];
  /** False when every file was over the size limit. */
  readonly attempted: boolean;
}

/** Resolves with no files when the picker is cancelled. */
export function pickMediaFiles(signal: AbortSignal): Promise<readonly File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*,video/*,audio/*';
    input.hidden = true;
    const done = (files: readonly File[]): void => { input.remove(); resolve(files); };
    input.addEventListener('change', () => done([...(input.files ?? [])]));
    input.addEventListener('cancel', () => done([]));
    signal.addEventListener('abort', () => done([]));
    document.body.append(input);
    input.click();
  });
}

export async function uploadMediaFiles(
  files: readonly File[], existingNames: Iterable<string>, log: FrontendLogger,
  onProgress: (done: number, total: number, failed: number) => void,
): Promise<UploadOutcome> {
  const failures: UploadFailure[] = [];
  const fail = (file: File, reason: string): void => {
    failures.push({ file: file.name, reason });
    log.warn(`inspect: asset upload failed for ${file.name}: ${reason}`);
  };
  const queue = files.filter(file => {
    if (file.size <= MAX_BYTES) return true;
    fail(file, `${(file.size / 1024 / 1024).toFixed(1)} MB > ${MAX_MB} MB`);
    return false;
  });
  const total = queue.length;
  if (total === 0) return { entries: [], failures, attempted: false };

  const taken = new Set(existingNames);
  const jobs = queue.map(file => {
    const { name, ext } = splitFileName(file.name);
    const assetName = uniqueName(name, taken);
    taken.add(assetName);
    return { file, assetName, ext };
  });
  const entries: NewAsset[] = [];
  const step = Math.max(1, Math.floor(total / 20));
  let done = 0;
  onProgress(0, total, failures.length);
  await Promise.all(Array.from({ length: Math.min(PARALLEL, total) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      try {
        const imageId = await uploadImageFile(job.file, job.file.name);
        entries.push({ assetName: job.assetName, imageId, ...(job.ext ? { ext: job.ext } : {}) });
      } catch (err) {
        fail(job.file, reasonOf(err));
      }
      done++;
      if (done === total || done % step === 0) onProgress(done, total, failures.length);
    }
  }));
  return { entries, failures, attempted: true };
}
