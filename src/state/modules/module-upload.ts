import type { RisuModule } from '../../core/schemas/module.js';
import {
  MODULE_SCHEMA_VERSION,
  pairModuleAssetsForUpload,
  type ModuleEnvelope,
} from './modules-store.js';

export interface DecodedRisum {
  readonly module: unknown;
  readonly assets: readonly Uint8Array[];
  readonly icon?: {
    readonly data: Uint8Array;
    readonly ext: string;
  };
}

interface ModuleUploadSource {
  readonly module: unknown;
  readonly assetCount: number;
  readonly assets?: readonly Uint8Array[];
  readonly icon?: DecodedRisum['icon'];
  readAsset(index: number): Promise<Uint8Array | undefined>;
  finish?(): Promise<number>;
}

interface SchemaParseSuccess {
  readonly success: true;
  readonly data: RisuModule;
}
interface SchemaParseFailure {
  readonly success: false;
  readonly error: { readonly issues: ReadonlyArray<{ readonly path: ReadonlyArray<string | number>; readonly message: string }> };
}
export type SchemaParseResult = SchemaParseSuccess | SchemaParseFailure;

interface ConsentRequest {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
}

export type UploadProgressFrame = {
  readonly type: 'import_progress';
  readonly phase: 'uploading_assets';
  readonly cancellable?: boolean;
  readonly message: string;
  readonly fraction: number;
};

export interface ImageUploadInput {
  readonly data: Uint8Array;
  readonly mime_type: string;
  readonly filename: string;
  readonly skip_thumbnail_processing?: boolean;
}
export interface ImageUploadResult {
  readonly id?: string;
  readonly error?: string;
}

export interface ModuleUploaderDeps {
  readonly decodeRisum: (bytes: Uint8Array) => DecodedRisum;
  readonly decodeCharx: (bytes: Uint8Array) => DecodedRisum;
  readonly parseSchema: (data: unknown) => SchemaParseResult;
  readonly newUuid: () => string;
  readonly requestConsent: (opts: ConsentRequest, userId: string, signal?: AbortSignal) => Promise<{ confirmed: boolean }>;
  readonly pairAssets: typeof pairModuleAssetsForUpload;
  readonly guessMimeType: (path: string) => string;
  readonly sniffImageMime: (bytes: Uint8Array) => { ext: string; mime: string } | null;
  readonly getSkipAssetThumbnails: (userId: string) => Promise<boolean>;
  readonly uploadImageOne: (input: ImageUploadInput, userId: string) => Promise<{ id?: string } | null>;
  readonly uploadImageMany: (
    items: readonly ImageUploadInput[],
    opts: { userId: string },
  ) => Promise<readonly ImageUploadResult[]>;
  readonly appendToJournal: (userId: string, moduleId: string, ids: readonly string[]) => Promise<void>;
  readonly discardUploads: (userId: string, moduleId: string, imageIds: readonly string[]) => Promise<void>;
  readonly syncWorldBook: (env: ModuleEnvelope, userId: string) => Promise<string | null>;
  readonly writeEnvelope: (userId: string, env: ModuleEnvelope) => Promise<void>;
  readonly emitProgress: (frame: UploadProgressFrame, userId: string) => void;
  readonly currentTranslatorSchemaVersion: number;
  /** Defaults to Risu's 5 seconds. */
  readonly retryDelayMs?: number;
  readonly log: { readonly info: (m: string) => void; readonly warn: (m: string) => void };
  readonly errMsg: (e: unknown) => string;
}

export interface ModuleUploadControl {
  readonly signal: AbortSignal;
  readonly beginSave: () => void;
}

export interface ModuleUploader {
  upload(bytes: Uint8Array, fileName: string, userId: string, control?: ModuleUploadControl): Promise<{ envelope: ModuleEnvelope }>;
  uploadSource(source: ModuleUploadSource, fileName: string, userId: string, control?: ModuleUploadControl): Promise<{ envelope: ModuleEnvelope }>;
}

const PROGRESS_BASE = 0.35;
const PROGRESS_END = 0.92;
const BATCH_MAX_ITEMS = 64;
const BATCH_MAX_BYTES = 16 * 1024 * 1024;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 5_000;

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

interface PendingImage {
  readonly name: string;
  readonly input: ImageUploadInput;
  readonly sniffedExt: string | undefined;
}

export function createModuleUploader(deps: ModuleUploaderDeps): ModuleUploader {
  /** Retries failed images like Risu's readModule and throws when any still fails. */
  async function uploadWithRetries(
    images: readonly PendingImage[],
    send: (inputs: readonly ImageUploadInput[]) => Promise<readonly ImageUploadResult[]>,
    onSaved: (image: PendingImage, imageId: string) => void,
    afterAttempt: () => Promise<void>,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    let pending = images;
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt > 0) {
        await wait(deps.retryDelayMs ?? RETRY_DELAY_MS, signal);
        signal?.throwIfAborted();
      }
      let results: readonly ImageUploadResult[] = [];
      let lastError = 'no image id returned';
      try {
        results = await send(pending.map((image) => image.input));
      } catch (err) {
        lastError = deps.errMsg(err);
      }
      const failed: PendingImage[] = [];
      for (const [index, image] of pending.entries()) {
        const result = results[index];
        if (result?.id) { onSaved(image, result.id); continue; }
        failed.push(image);
        lastError = result?.error ?? lastError;
        deps.log.warn(`processModuleUpload: upload failed name=${image.name} attempt=${attempt + 1}: ${lastError}`);
      }
      await afterAttempt();
      signal?.throwIfAborted();
      if (failed.length > 0 && attempt === MAX_RETRIES) {
        const names = failed.slice(0, 3).map((image) => image.name).join(', ') + (failed.length > 3 ? ', …' : '');
        throw new Error(`Failed to save ${failed.length} module asset(s) (${names}): ${lastError}`);
      }
      pending = failed;
    }
  }

  async function upload(
    bytesIn: Uint8Array,
    fileName: string,
    userId: string,
    control?: ModuleUploadControl,
  ): Promise<{ envelope: ModuleEnvelope }> {
    control?.signal.throwIfAborted();
    const t0 = Date.now();
    const inputBytes = bytesIn.byteLength;
    deps.log.info(
      `processModuleUpload: file=${fileName} bytes=${inputBytes} userId=${userId}`,
    );
    const tDecodeStart = Date.now();
    const isCharx = fileName.toLowerCase().endsWith('.charx');
    const decoded = isCharx
      ? deps.decodeCharx(bytesIn)
      : deps.decodeRisum(bytesIn);
    // Both decoders return independent per-asset buffers, so the source is no longer needed.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (bytesIn as any) = new Uint8Array(0);
    deps.log.info(
      `processModuleUpload: decode ${isCharx ? 'CharX' : 'RisuM'} done ` +
        `assets=${decoded.assets.length} icon=${decoded.icon ? 'yes' : 'no'} ` +
        `elapsed=${Date.now() - tDecodeStart}ms`,
    );
    return uploadSource({
      module: decoded.module,
      assetCount: decoded.assets.length,
      assets: decoded.assets,
      ...(decoded.icon ? { icon: decoded.icon } : {}),
      readAsset: async (index) => decoded.assets[index],
    }, fileName, userId, control, t0);
  }

  async function uploadSource(
    source: ModuleUploadSource,
    fileName: string,
    userId: string,
    control?: ModuleUploadControl,
    t0 = Date.now(),
  ): Promise<{ envelope: ModuleEnvelope }> {
    control?.signal.throwIfAborted();
    const parsed = deps.parseSchema(source.module);
    if (!parsed.success) {
      throw new Error(
        `decoded module failed schema validation,${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      );
    }
    const moduleBody = parsed.data;
    if (typeof moduleBody.id !== 'string' || moduleBody.id.length === 0) {
      throw new Error('module is missing an `id` cannot store');
    }
    // Risu parity: every upload of a module gets a fresh UUID, so two uploads
    // of the same .risum produce two independent entries.
    const sourceModuleId = moduleBody.id;
    moduleBody.id = deps.newUuid();
    deps.log.info(
      `processModuleUpload: assigned fresh id=${moduleBody.id} ` +
        `(source id was ${sourceModuleId})`,
    );

    const uploadedIds: string[] = [];
    let writing = false;
    try {
    if (moduleBody.lowLevelAccess === true) {
      deps.log.info(
        `processModuleUpload: lowLevelAccess=true for module=${moduleBody.id} ` +
          `name="${moduleBody.name ?? '<unnamed>'}",prompting consent`,
      );
      let confirmed = false;
      try {
        const res = await deps.requestConsent({
          title: `Module "${moduleBody.name ?? moduleBody.id}" requests low-level access`,
          message:
            `This module declares low-level access: its triggers can call runLLM, ` +
            `runImgGen, request, and other privileged APIs that consume tokens, ` +
            `hit external services, and read your chat state.\n\n` +
            `Only accept if you trust the source of this module.\n\n` +
            `Decline to refuse the upload, the module will not be added to your library.`,
          confirmLabel: 'Grant access',
          cancelLabel: 'Decline',
        }, userId, control?.signal);
        confirmed = !!res?.confirmed;
      } catch (err) {
        deps.log.warn(
          `processModuleUpload: consent prompt threw: ${deps.errMsg(err)},treating as decline`,
        );
        confirmed = false;
      }
      control?.signal.throwIfAborted();
      if (!confirmed) {
        deps.log.info(`processModuleUpload: consent declined for module=${moduleBody.id},aborting upload`);
        throw new Error(
          `Module "${moduleBody.name ?? moduleBody.id}" requires low-level access; consent declined.`,
        );
      }
      deps.log.info(`processModuleUpload: low-level access consent granted for module=${moduleBody.id}`);
    }

    const moduleAssetIndex: Record<string, { imageId: string; ext?: string }> = {};
    let emptyAssets = 0;
    if (source.assetCount > 0) {
      const moduleAssets = (moduleBody.assets ?? []) as readonly (readonly [string, string, string])[];
      const pending = source.assets
        ? deps.pairAssets(moduleAssets, source.assets, () => '', deps.guessMimeType)
        : moduleAssets.slice(0, source.assetCount).flatMap((triple, sourceIndex) => {
            const path = Array.isArray(triple) && typeof triple[0] === 'string' ? triple[0] : '';
            return path.length > 0
              ? [{ path, base64: '', mimeType: deps.guessMimeType(path), sourceIndex }]
              : [];
          });
      if (pending.length < source.assetCount) {
        deps.log.warn(
          `processModuleUpload: ${source.assetCount - pending.length} asset(s) ` +
            `couldn't be paired with a module.assets[] name, dropped. ` +
            `(decoded.assets index out of bounds vs module.assets list.)`,
        );
      }

      const tUpload = Date.now();
      const totalCount = pending.length;
      let processed = 0;
      const moduleNameForProgress = typeof moduleBody.name === 'string' && moduleBody.name.length > 0
        ? moduleBody.name
        : moduleBody.id;
      const journalBuffer: string[] = [];
      let journalChain: Promise<void> = Promise.resolve();
      const flushJournal = (): void => {
        if (journalBuffer.length === 0) return;
        const ids = journalBuffer.splice(0);
        journalChain = journalChain.then(async () => {
          try {
            await deps.appendToJournal(userId, moduleBody.id, ids);
          } catch (err) {
            journalBuffer.unshift(...ids);
            deps.log.warn(`processModuleUpload: journal flush failed module=${moduleBody.id}: ${deps.errMsg(err)}`);
          }
        });
      };
      const recordUploaded = (assetName: string, imageId: string, sniffedExt?: string): void => {
        let ext = sniffedExt;
        if (ext === undefined) {
          const lastDot = assetName.lastIndexOf('.');
          if (lastDot > 0) ext = assetName.slice(lastDot + 1).toLowerCase();
        }
        moduleAssetIndex[assetName] = ext !== undefined
          ? { imageId, ext }
          : { imageId };
        journalBuffer.push(imageId);
        uploadedIds.push(imageId);
      };
      const emitProgress = (): void => {
        const frac = totalCount === 0
          ? PROGRESS_END
          : PROGRESS_BASE + (PROGRESS_END - PROGRESS_BASE) * (processed / totalCount);
        deps.emitProgress({
          type: 'import_progress',
          phase: 'uploading_assets',
          cancellable: !!control,
          message: `Uploading module assets for ${moduleNameForProgress} (${processed}/${totalCount})…`,
          fraction: frac,
        }, userId);
      };

      if (totalCount > 0) {
        const skipThumbnails = await deps.getSkipAssetThumbnails(userId);
        deps.log.info(
          `processModuleUpload: uploading ${totalCount} asset(s) via spindle.images.uploadMany ` +
            `(module=${moduleBody.id}, batched, skipThumbnails=${skipThumbnails})`,
        );
        let i = 0;
        let deferred: { sourceIndex: number; bytes: Uint8Array } | undefined;
        while (i < pending.length) {
          control?.signal.throwIfAborted();
          const batch: PendingImage[] = [];
          let batchBytes = 0;
          while (i < pending.length && batch.length < BATCH_MAX_ITEMS) {
            const meta = pending[i];
            const bytes = meta
              ? deferred?.sourceIndex === meta.sourceIndex
                ? deferred.bytes
                : await source.readAsset(meta.sourceIndex)
              : undefined;
            control?.signal.throwIfAborted();
            if (!meta || !bytes) { i += 1; continue; }
            // Risu exports an unreadable image as zero bytes, which the host refuses to store.
            if (bytes.byteLength === 0) {
              deps.log.warn(`processModuleUpload: skipped empty asset name=${meta.path}`);
              emptyAssets += 1;
              processed += 1;
              i += 1;
              continue;
            }
            if (batch.length > 0 && batchBytes + bytes.byteLength > BATCH_MAX_BYTES) {
              deferred = { sourceIndex: meta.sourceIndex, bytes };
              break;
            }
            deferred = undefined;
            const sniff = deps.sniffImageMime(bytes);
            const uploadFilename = sniff ? `${meta.path}.${sniff.ext}` : meta.path;
            const uploadMime = sniff?.mime ?? meta.mimeType;
            batch.push({
              name: meta.path,
              sniffedExt: sniff?.ext,
              input: {
                data: bytes,
                mime_type: uploadMime,
                filename: uploadFilename,
                ...(skipThumbnails ? { skip_thumbnail_processing: true } : {}),
              },
            });
            batchBytes += bytes.byteLength;
            i += 1;
          }
          await uploadWithRetries(
            batch,
            (inputs) => deps.uploadImageMany(inputs, { userId }),
            (image, imageId) => {
              recordUploaded(image.name, imageId, image.sniffedExt);
              processed += 1;
            },
            async () => {
              flushJournal();
              await journalChain;
            },
            control?.signal,
          );
          emitProgress();
        }
      }
      flushJournal();
      await journalChain;
      deps.log.info(
        `processModuleUpload: uploaded ${Object.keys(moduleAssetIndex).length}/${pending.length} ` +
          `empty=${emptyAssets} elapsed=${Date.now() - tUpload}ms`,
      );
    }

    control?.signal.throwIfAborted();
    const actualAssetCount = await source.finish?.() ?? source.assetCount;

    control?.signal.throwIfAborted();
    if (source.icon && source.icon.data.byteLength === 0) {
      moduleBody.icon = '';
      deps.log.warn(`processModuleUpload: skipped empty module icon module=${moduleBody.id}`);
    } else if (source.icon) {
      const declaredExt = /^[a-z0-9]{1,10}$/i.test(source.icon.ext)
        ? source.icon.ext.toLowerCase()
        : '';
      const sniff = deps.sniffImageMime(source.icon.data);
      const ext = sniff?.ext ?? declaredExt;
      const filename = ext ? `module-icon.${ext}` : 'module-icon';
      const input = { data: source.icon.data, mime_type: sniff?.mime ?? deps.guessMimeType(filename), filename };
      const iconIds: string[] = [];
      await uploadWithRetries(
        [{ name: filename, input, sniffedExt: sniff?.ext }],
        async () => [await deps.uploadImageOne(input, userId) ?? {}],
        (_image, imageId) => {
          moduleBody.icon = imageId;
          uploadedIds.push(imageId);
          iconIds.push(imageId);
        },
        async () => {
          if (iconIds.length === 0) return;
          try {
            await deps.appendToJournal(userId, moduleBody.id, iconIds);
          } catch (err) {
            deps.log.warn(
              `processModuleUpload: icon journal append failed module=${moduleBody.id}: ${deps.errMsg(err)}`,
            );
          }
        },
        control?.signal,
      );
    }

    control?.signal.throwIfAborted();
    control?.beginSave();
    const baseEnvelope: ModuleEnvelope = {
      schema_version: MODULE_SCHEMA_VERSION,
      id: moduleBody.id,
      filename: fileName,
      uploaded_at: Date.now(),
      module: moduleBody,
      asset_index: moduleAssetIndex,
      translator_schema_version: deps.currentTranslatorSchemaVersion,
    };
    const wbId = await deps.syncWorldBook(baseEnvelope, userId);
    const envelope: ModuleEnvelope = {
      schema_version: baseEnvelope.schema_version,
      id: baseEnvelope.id,
      filename: baseEnvelope.filename,
      uploaded_at: baseEnvelope.uploaded_at,
      module: baseEnvelope.module,
      asset_index: baseEnvelope.asset_index,
      ...(baseEnvelope.translator_schema_version !== undefined
        ? { translator_schema_version: baseEnvelope.translator_schema_version }
        : {}),
      ...(wbId ? { installed_world_book_id: wbId } : {}),
    };
    writing = true;
    await deps.writeEnvelope(userId, envelope);
    deps.log.info(
      `processModuleUpload: ok id=${envelope.id} name=${moduleBody.name} ` +
        `lore=${(moduleBody.lorebook ?? []).length} ` +
        `regex=${(moduleBody.regex ?? []).length} ` +
        `triggers=${(moduleBody.trigger ?? []).length} ` +
        `assets=${actualAssetCount} ` +
        `icon=${moduleBody.icon ? 'yes' : 'no'} ` +
        `emptyAssets=${emptyAssets} ` +
        `wb=${envelope.installed_world_book_id ?? '-'} ` +
        `elapsed=${Date.now() - t0}ms`,
    );
    return { envelope };
    } catch (error) {
      if (control?.signal.aborted) await deps.discardUploads(userId, moduleBody.id, uploadedIds);
      // A failed write may still have stored the module, whose images must survive.
      else if (!writing && uploadedIds.length > 0) {
        try {
          await deps.discardUploads(userId, moduleBody.id, uploadedIds);
        } catch (err) {
          throw new Error(`${deps.errMsg(error)}. ${deps.errMsg(err)}`, { cause: error });
        }
      }
      throw error;
    }
  }

  return { upload, uploadSource };
}
