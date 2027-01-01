import { describe, expect, test } from 'bun:test';
import type { RisuModule } from '../../../src/core/schemas/module.js';
import {
  createModuleUploader,
  type ModuleUploaderDeps,
} from '../../../src/state/modules/module-upload.js';

function moduleBody(assetNames: readonly string[]): RisuModule {
  return {
    id: 'source-id',
    name: 'Stream Test',
    assets: assetNames.map((name) => [name, '', '']),
  } as unknown as RisuModule;
}

function uploader(
  body: RisuModule,
  uploadMany: ModuleUploaderDeps['uploadImageMany'] = async (items) =>
    items.map((_, index) => ({ id: `batch-${index}` })),
) {
  const batches: number[] = [];
  let uploadedOne = 0;
  const journaled: string[][] = [];
  const warns: string[] = [];
  const discarded: string[] = [];
  const deps: ModuleUploaderDeps = {
    decodeRisum: () => { throw new Error('unused'); },
    decodeCharx: () => { throw new Error('unused'); },
    parseSchema: () => ({ success: true, data: body }),
    newUuid: () => 'new-id',
    requestConsent: async () => ({ confirmed: true }),
    pairAssets: () => [],
    guessMimeType: () => 'application/octet-stream',
    sniffImageMime: () => null,
    getSkipAssetThumbnails: async () => false,
    uploadImageOne: async () => ({ id: `one-${++uploadedOne}` }),
    uploadImageMany: async (items, opts) => {
      batches.push(items.length);
      return uploadMany(items, opts);
    },
    appendToJournal: async (_userId, _moduleId, ids) => { journaled.push([...ids]); },
    discardUploads: async (_userId, _moduleId, ids) => { discarded.push(...ids); },
    retryDelayMs: 0,
    syncWorldBook: async () => null,
    writeEnvelope: async () => {},
    emitProgress: () => {},
    currentTranslatorSchemaVersion: 1,
    log: { info: () => {}, warn: (message) => { warns.push(message); } },
    errMsg: (error) => error instanceof Error ? error.message : String(error),
  };
  return { value: createModuleUploader(deps), batches, journaled, warns, discarded, uploadedOne: () => uploadedOne };
}

describe('ModuleUploader.uploadSource', () => {
  test('reads a sequential source in order without overlap', async () => {
    const { value, batches, uploadedOne } = uploader(moduleBody(['a', 'b', 'c']));
    const indexes: number[] = [];
    let active = 0;
    let maxActive = 0;

    await value.uploadSource({
      module: {},
      assetCount: 3,
      async readAsset(index) {
        indexes.push(index);
        active++;
        maxActive = Math.max(maxActive, active);
        await Bun.sleep(1);
        active--;
        return Uint8Array.of(index);
      },
      async finish() { return 3; },
    }, 'large.risum', 'user-1');

    expect(indexes).toEqual([0, 1, 2]);
    expect(maxActive).toBe(1);
    expect(batches).toEqual([3]);
    expect(uploadedOne()).toBe(0);
  });

  test('carries a consumed asset across the 16 MiB batch boundary', async () => {
    const { value, batches } = uploader(moduleBody(['large', 'small']));
    const assets = [new Uint8Array(16 * 1024 * 1024), Uint8Array.of(1)];
    const indexes: number[] = [];

    await value.uploadSource({
      module: {},
      assetCount: assets.length,
      async readAsset(index) {
        indexes.push(index);
        return assets[index];
      },
      async finish() { return assets.length; },
    }, 'large.risum', 'user-1');

    expect(indexes).toEqual([0, 1]);
    expect(batches).toEqual([1, 1]);
  });

  test('a failed item refuses the module after the source was read only once', async () => {
    const { value, batches, journaled, discarded } = uploader(
      moduleBody(['ok', 'bad']),
      async (items) => items.map(item => item.filename === 'ok' ? { id: 'image-ok' } : { error: 'failed' }),
    );
    const indexes: number[] = [];

    await expect(value.uploadSource({
      module: {},
      assetCount: 2,
      async readAsset(index) { indexes.push(index); return Uint8Array.of(index); },
    }, 'module.risum', 'user-1')).rejects.toThrow('Failed to save 1 module asset(s) (bad): failed');

    expect(indexes).toEqual([0, 1]);
    expect(batches).toEqual([2, 1, 1, 1]);
    expect(journaled).toEqual([['image-ok']]);
    expect(discarded).toEqual(['image-ok']);
  });

  test('a batch that keeps throwing stops before later batches', async () => {
    const names = Array.from({ length: 65 }, (_, index) => `asset-${index}`);
    const { value, batches } = uploader(moduleBody(names), async () => { throw new Error('network'); });

    await expect(value.uploadSource({
      module: {},
      assetCount: names.length,
      async readAsset() { return Uint8Array.of(1); },
    }, 'module.risum', 'user-1')).rejects.toThrow('Failed to save 64 module asset(s) (asset-0, asset-1, asset-2, …): network');

    expect(batches).toEqual([64, 64, 64, 64]);
  });

  test('uploads and journals the module icon through the single-image API', async () => {
    const { value, journaled, uploadedOne } = uploader(moduleBody([]));

    const result = await value.uploadSource({
      module: {},
      assetCount: 0,
      icon: { data: Uint8Array.of(1), ext: 'png' },
      async readAsset() { return undefined; },
    }, 'module.risum', 'user-1');

    expect(result.envelope.module.icon).toBe('one-1');
    expect(uploadedOne()).toBe(1);
    expect(journaled).toEqual([['one-1']]);
  });
});
