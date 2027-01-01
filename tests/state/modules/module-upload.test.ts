import { describe, test, expect } from 'bun:test';
import {
  createModuleUploader,
  type ModuleUploaderDeps,
  type DecodedRisum,
  type ImageUploadInput,
  type ImageUploadResult,
  type SchemaParseResult,
  type UploadProgressFrame,
} from '../../../src/state/modules/module-upload.js';
import type { ModuleEnvelope } from '../../../src/state/modules/modules-store.js';
import type { RisuModule } from '../../../src/core/schemas/module.js';

interface MockState {
  decodeCalls: number;
  charxDecodeCalls: number;
  parseCalls: number;
  uuidCalls: number;
  consentCalls: Array<{ title: string; userId: string }>;
  uploadOneCalls: Array<{ filename: string; mime: string; userId: string }>;
  uploadManyCalls: Array<{ items: readonly ImageUploadInput[]; userId: string }>;
  journalAppends: Array<{ moduleId: string; ids: readonly string[] }>;
  syncWorldBookCalls: Array<{ envId: string; userId: string }>;
  writeEnvelopeCalls: ModuleEnvelope[];
  progressFrames: Array<{ frame: UploadProgressFrame; userId: string }>;
  discarded: string[];
  warns: string[];
  infos: string[];
}

function defaultModuleBody(): RisuModule {
  return {
    name: 'TestModule',
    description: 'd',
    id: 'src-id-aaa',
    lorebook: undefined,
    regex: undefined,
    cjs: undefined,
    trigger: undefined,
    lowLevelAccess: undefined,
    hideIcon: undefined,
    backgroundEmbedding: undefined,
    assets: undefined,
    namespace: undefined,
    customModuleToggle: undefined,
    mcp: undefined,
  } as unknown as RisuModule;
}

function makeMockDeps(overrides: {
  decoded?: DecodedRisum;
  decodedCharx?: DecodedRisum;
  parse?: SchemaParseResult;
  uuid?: () => string;
  consent?: ModuleUploaderDeps['requestConsent'];
  uploadOne?: ModuleUploaderDeps['uploadImageOne'];
  uploadMany?: ModuleUploaderDeps['uploadImageMany'];
  syncWorldBook?: ModuleUploaderDeps['syncWorldBook'];
  writeEnvelope?: ModuleUploaderDeps['writeEnvelope'];
  appendToJournal?: ModuleUploaderDeps['appendToJournal'];
  sniff?: ModuleUploaderDeps['sniffImageMime'];
  skipAssetThumbnails?: boolean;
} = {}): { deps: ModuleUploaderDeps; state: MockState } {
  const state: MockState = {
    decodeCalls: 0,
    charxDecodeCalls: 0,
    parseCalls: 0,
    uuidCalls: 0,
    consentCalls: [],
    uploadOneCalls: [],
    uploadManyCalls: [],
    journalAppends: [],
    syncWorldBookCalls: [],
    writeEnvelopeCalls: [],
    progressFrames: [],
    discarded: [],
    warns: [],
    infos: [],
  };
  const decoded: DecodedRisum = overrides.decoded ?? { module: {}, assets: [] };
  const decodedCharx: DecodedRisum = overrides.decodedCharx ?? decoded;
  const parse: SchemaParseResult = overrides.parse ?? { success: true, data: defaultModuleBody() };
  const uploadImageMany: ModuleUploaderDeps['uploadImageMany'] =
    overrides.uploadMany ?? (async (items, opts) => {
      state.uploadManyCalls.push({ items, userId: opts.userId });
      return items.map((_, i) => ({ id: `bimg-${state.uploadManyCalls.length}-${i}` }));
    });
  const baseDeps: ModuleUploaderDeps = {
    decodeRisum: () => { state.decodeCalls += 1; return decoded; },
    decodeCharx: () => { state.charxDecodeCalls += 1; return decodedCharx; },
    parseSchema: () => { state.parseCalls += 1; return parse; },
    newUuid: overrides.uuid ?? (() => { state.uuidCalls += 1; return `uuid-${state.uuidCalls}`; }),
    requestConsent: overrides.consent ?? (async (opts, userId) => {
      state.consentCalls.push({ title: opts.title, userId });
      return { confirmed: true };
    }),
    pairAssets: (manifest, bytesList) => {
      const out: { path: string; base64: string; mimeType: string; sourceIndex: number }[] = [];
      const n = Math.min(manifest.length, bytesList.length);
      for (let i = 0; i < n; i++) {
        const t = manifest[i];
        if (!t || typeof t[0] !== 'string' || t[0].length === 0) continue;
        out.push({
          path: t[0],
          base64: '',
          mimeType: 'application/octet-stream',
          sourceIndex: i,
        });
      }
      return out;
    },
    guessMimeType: (path) => path.endsWith('.png') ? 'image/png' : 'application/octet-stream',
    sniffImageMime: overrides.sniff ?? (() => null),
    getSkipAssetThumbnails: async () => overrides.skipAssetThumbnails === true,
    uploadImageOne: overrides.uploadOne ?? (async (input, userId) => {
      state.uploadOneCalls.push({ filename: input.filename, mime: input.mime_type, userId });
      return { id: `img-${state.uploadOneCalls.length}` };
    }),
    uploadImageMany,
    appendToJournal: overrides.appendToJournal ?? (async (_uid, moduleId, ids) => {
      state.journalAppends.push({ moduleId, ids });
    }),
    discardUploads: async (_uid, _moduleId, ids) => { state.discarded.push(...ids); },
    retryDelayMs: 0,
    syncWorldBook: overrides.syncWorldBook ?? (async (env, userId) => {
      state.syncWorldBookCalls.push({ envId: env.id, userId });
      return null;
    }),
    writeEnvelope: overrides.writeEnvelope ?? (async (_uid, env) => {
      state.writeEnvelopeCalls.push(env);
    }),
    emitProgress: (frame, userId) => state.progressFrames.push({ frame, userId }),
    currentTranslatorSchemaVersion: 5,
    log: {
      info: (m) => state.infos.push(m),
      warn: (m) => state.warns.push(m),
    },
    errMsg: (e) => (e instanceof Error ? e.message : String(e)),
  };
  return { deps: baseDeps, state };
}

describe('createModuleUploader: schema + id validation', () => {
  test('schema parse failure throws with concatenated issues', async () => {
    const { deps } = makeMockDeps({
      parse: {
        success: false,
        error: { issues: [{ path: ['name'], message: 'bad' }, { path: ['id'], message: 'missing' }] },
      },
    });
    const u = createModuleUploader(deps);
    await expect(u.upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow(/schema validation/);
  });

  test('moduleBody.id missing throws', async () => {
    const body = defaultModuleBody();
    body.id = '';
    const { deps } = makeMockDeps({ parse: { success: true, data: body } });
    const u = createModuleUploader(deps);
    await expect(u.upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow(/missing an `id`/);
  });

  test('fresh UUID assigned to moduleBody.id', async () => {
    const body = defaultModuleBody();
    body.id = 'src-original-id';
    const { deps, state } = makeMockDeps({
      parse: { success: true, data: body },
      uuid: () => 'fresh-uuid-x',
    });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(result.envelope.id).toBe('fresh-uuid-x');
    expect(result.envelope.module.id).toBe('fresh-uuid-x');
    // syncWorldBook saw the fresh id, not the source
    expect(state.syncWorldBookCalls).toEqual([{ envId: 'fresh-uuid-x', userId: 'u-1' }]);
  });

  test('dispatches .charx files to the CharX decoder and still assigns a fresh id', async () => {
    const body = defaultModuleBody();
    body.id = 'charx-source-id';
    const { deps, state } = makeMockDeps({
      decodedCharx: { module: { name: 'raw-charx' }, assets: [] },
      parse: { success: true, data: body },
      uuid: () => 'fresh-charx-id',
    });
    const result = await createModuleUploader(deps)
      .upload(new Uint8Array([1]), 'weather.MODULE.CHARX', 'u-1');
    expect(state.charxDecodeCalls).toBe(1);
    expect(state.decodeCalls).toBe(0);
    expect(result.envelope.id).toBe('fresh-charx-id');
  });
});

describe('createModuleUploader: CharX icon', () => {
  test('uploads icon outside module assets, persists its id, and journals it', async () => {
    const body = defaultModuleBody();
    body.icon = '';
    const { deps, state } = makeMockDeps({
      decodedCharx: {
        module: {},
        assets: [],
        icon: { data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), ext: 'png' },
      },
      parse: { success: true, data: body },
      sniff: () => ({ ext: 'png', mime: 'image/png' }),
    });

    const result = await createModuleUploader(deps)
      .upload(new Uint8Array([1]), 'icons.module.charx', 'u-1');

    expect(state.uploadOneCalls).toEqual([
      { filename: 'module-icon.png', mime: 'image/png', userId: 'u-1' },
    ]);
    expect(result.envelope.module.icon).toBe('img-1');
    expect(result.envelope.asset_index).toEqual({});
    expect(state.journalAppends).toEqual([
      { moduleId: result.envelope.id, ids: ['img-1'] },
    ]);
  });
});

describe('createModuleUploader: lowLevelAccess consent', () => {
  function makeLowLevelDeps(consent: ModuleUploaderDeps['requestConsent']) {
    const body = defaultModuleBody();
    body.lowLevelAccess = true;
    return makeMockDeps({
      parse: { success: true, data: body },
      consent,
    });
  }

  test('consent confirmed continues', async () => {
    const { deps, state } = makeLowLevelDeps(async () => ({ confirmed: true }));
    const u = createModuleUploader(deps);
    await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.writeEnvelopeCalls).toHaveLength(1);
  });

  test('consent declined throws', async () => {
    const { deps } = makeLowLevelDeps(async () => ({ confirmed: false }));
    const u = createModuleUploader(deps);
    await expect(u.upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow(/consent declined/);
  });

  test('consent throws is treated as decline', async () => {
    const { deps, state } = makeLowLevelDeps(async () => { throw new Error('modal blew'); });
    const u = createModuleUploader(deps);
    await expect(u.upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow(/consent declined/);
    expect(state.warns.some((w) => w.includes('consent prompt threw'))).toBe(true);
  });
});

describe('createModuleUploader: asset upload (batched path)', () => {
  test('uploads assets via uploadImageMany only, uploadImageOne stays icon-only', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', ''], ['b.png', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([1]), new Uint8Array([2])] },
      parse: { success: true, data: body },
    });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.uploadManyCalls).toHaveLength(1);
    expect(state.uploadManyCalls[0]!.items).toHaveLength(2);
    expect(state.uploadOneCalls).toHaveLength(0);
    expect(Object.keys(result.envelope.asset_index)).toEqual(['a.png', 'b.png']);
  });

  test('skipAssetThumbnails stamps skip_thumbnail_processing on asset items, never on the icon', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', ''], ['b.png', '', '']];
    body.icon = '';
    const capturedOne: Array<boolean | undefined> = [];
    const { deps, state } = makeMockDeps({
      decoded: {
        module: {},
        assets: [new Uint8Array([1]), new Uint8Array([2])],
        icon: { data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), ext: 'png' },
      },
      parse: { success: true, data: body },
      skipAssetThumbnails: true,
      uploadOne: async (input) => {
        capturedOne.push(input.skip_thumbnail_processing);
        return { id: 'icon-1' };
      },
    });
    const u = createModuleUploader(deps);
    await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.uploadManyCalls).toHaveLength(1);
    expect(state.uploadManyCalls[0]!.items.every((i) => i.skip_thumbnail_processing === true)).toBe(true);
    expect(capturedOne).toEqual([undefined]);
  });

  test('default settings leave skip_thumbnail_processing off module asset items', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([1])] },
      parse: { success: true, data: body },
    });
    const u = createModuleUploader(deps);
    await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.uploadManyCalls[0]!.items.every((i) => i.skip_thumbnail_processing === undefined)).toBe(true);
  });

  const failing = (names: string[], uploadMany: ModuleUploaderDeps['uploadImageMany']) => {
    const body = defaultModuleBody();
    body.assets = names.map(name => [name, '', '']);
    return makeMockDeps({
      decoded: { module: {}, assets: names.map(() => Uint8Array.of(1)) },
      parse: { success: true, data: body },
      uploadMany,
    });
  };

  test('only failed assets are sent again, and a later success keeps the module', async () => {
    const sent: string[][] = [];
    const { deps, state } = failing(['ok.png', 'flaky.png'], async items => {
      sent.push(items.map(item => item.filename));
      return items.map(item => item.filename === 'ok.png' || sent.length === 3 ? { id: `id-${item.filename}` } : { error: 'busy' });
    });
    const result = await createModuleUploader(deps).upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(sent).toEqual([['ok.png', 'flaky.png'], ['flaky.png'], ['flaky.png']]);
    expect(Object.keys(result.envelope.asset_index).sort()).toEqual(['flaky.png', 'ok.png']);
    expect(state.discarded).toEqual([]);
  });

  test.each<[string, ModuleUploaderDeps['uploadImageMany'], string]>([
    ['reports an error', async items => items.map(() => ({ error: 'disk full' })), 'disk full'],
    ['throws', async () => { throw new Error('net'); }, 'net'],
    ['returns no id', async items => items.map(() => ({})), 'no image id'],
    ['returns too few results', async () => [], 'no image id'],
  ])('an asset that still fails after three retries refuses the module when the host %s', async (_name, uploadMany, reason) => {
    let calls = 0;
    const { deps, state } = failing(['bad.png'], (items, opts) => { calls++; return uploadMany(items, opts); });
    const pending = createModuleUploader(deps).upload(new Uint8Array(0), 'm.risum', 'u-1');
    await expect(pending).rejects.toThrow(/Failed to save 1 module asset\(s\) \(bad\.png\)/);
    await expect(pending).rejects.toThrow(reason);
    expect(calls).toBe(4);
    expect(state.syncWorldBookCalls).toEqual([]);
    expect(state.writeEnvelopeCalls).toEqual([]);
  });

  test('a refused module leaves no uploaded images behind', async () => {
    const { deps, state } = failing(['ok.png', 'bad.png'], async items => items.map(item => item.filename === 'ok.png' ? { id: 'ok' } : { error: 'fail' }));
    await expect(createModuleUploader(deps).upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow('bad.png');
    expect(state.discarded).toEqual(['ok']);
  });

  test('a failed cleanup is reported together with the import error', async () => {
    const { deps } = failing(['ok.png', 'bad.png'], async items => items.map(item => item.filename === 'ok.png' ? { id: 'ok' } : { error: 'fail' }));
    const pending = createModuleUploader({ ...deps, discardUploads: async () => { throw new Error('images remain'); } }).upload(new Uint8Array(0), 'm.risum', 'u-1');
    await expect(pending).rejects.toThrow(/bad\.png.*images remain/);
  });

  test('cancelling ends the wait between retries', async () => {
    const abort = new AbortController();
    const { deps } = failing(['bad.png'], async () => { setTimeout(() => abort.abort(), 1); return [{ error: 'fail' }]; });
    const pending = createModuleUploader({ ...deps, retryDelayMs: 60_000 })
      .upload(new Uint8Array(0), 'm.risum', 'u-1', { signal: abort.signal, beginSave: () => {} });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('a blank asset is skipped, because Risu exports unreadable images that way', async () => {
    const body = defaultModuleBody();
    body.assets = [['blank.png', '', ''], ['ok.png', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array(0), Uint8Array.of(1)], icon: { data: new Uint8Array(0), ext: 'png' } },
      parse: { success: true, data: body },
    });
    const result = await createModuleUploader(deps).upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.uploadManyCalls[0]!.items.map(item => item.filename)).toEqual(['ok.png']);
    expect(state.uploadOneCalls).toEqual([]);
    expect(Object.keys(result.envelope.asset_index)).toEqual(['ok.png']);
    expect(state.warns.some(message => message.includes('skipped empty asset name=blank.png'))).toBe(true);
  });

  test('an icon that cannot be saved refuses the module', async () => {
    let calls = 0;
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [], icon: { data: Uint8Array.of(1), ext: 'png' } },
      uploadOne: async () => { calls++; return null; },
    });
    await expect(createModuleUploader(deps).upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow('module-icon.png');
    expect(calls).toBe(4);
    expect(state.writeEnvelopeCalls).toEqual([]);
  });
});

describe('createModuleUploader: MIME sniffing + ext handling', () => {
  test('sniffed PNG bytes get .png extension appended to filename', async () => {
    const body = defaultModuleBody();
    body.assets = [['noext', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([0x89, 0x50, 0x4e, 0x47])] },
      parse: { success: true, data: body },
      sniff: () => ({ ext: 'png', mime: 'image/png' }),
    });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.uploadManyCalls[0]!.items[0]!.filename).toBe('noext.png');
    expect(state.uploadManyCalls[0]!.items[0]!.mime_type).toBe('image/png');
    expect(result.envelope.asset_index['noext']).toEqual({ imageId: 'bimg-1-0' as never, ext: 'png' });
  });

  test('asset name has extension and sniff returns null => uses name as-is, derives ext from name', async () => {
    const body = defaultModuleBody();
    body.assets = [['pic.jpg', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([0])] },
      parse: { success: true, data: body },
      sniff: () => null,
    });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.uploadManyCalls[0]!.items[0]!.filename).toBe('pic.jpg');
    expect(result.envelope.asset_index['pic.jpg']).toEqual({ imageId: 'bimg-1-0' as never, ext: 'jpg' });
  });

  test('asset name with no extension and sniff null => no ext on entry', async () => {
    const body = defaultModuleBody();
    body.assets = [['noext', '', '']];
    const { deps } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([0])] },
      parse: { success: true, data: body },
      sniff: () => null,
    });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(result.envelope.asset_index['noext']).toEqual({ imageId: 'bimg-1-0' as never });
  });
});

describe('createModuleUploader: world_book sync', () => {
  test('syncWorldBook returns wbId => installed_world_book_id present', async () => {
    const { deps } = makeMockDeps({
      syncWorldBook: async () => 'wb-x',
    });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(result.envelope.installed_world_book_id).toBe('wb-x');
  });

  test('syncWorldBook returns null => installed_world_book_id absent', async () => {
    const { deps } = makeMockDeps({ syncWorldBook: async () => null });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect('installed_world_book_id' in result.envelope).toBe(false);
  });

  test('a world book that cannot be created refuses the module and removes its images', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [Uint8Array.of(1)] },
      parse: { success: true, data: body },
      syncWorldBook: async () => { throw new Error('wb-bad'); },
    });
    await expect(createModuleUploader(deps).upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow('wb-bad');
    expect(state.writeEnvelopeCalls).toEqual([]);
    expect(state.discarded).toEqual(['bimg-1-0']);
  });
});

describe('createModuleUploader: writeEnvelope + final shape', () => {
  test('writeEnvelope receives the final envelope', async () => {
    const { deps, state } = makeMockDeps();
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.writeEnvelopeCalls).toHaveLength(1);
    expect(state.writeEnvelopeCalls[0]).toBe(result.envelope);
  });

  test('writeEnvelope throws => propagates and keeps images the stored module may use', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [Uint8Array.of(1)] },
      parse: { success: true, data: body },
      writeEnvelope: async () => { throw new Error('disk full'); },
    });
    const u = createModuleUploader(deps);
    await expect(u.upload(new Uint8Array(0), 'm.risum', 'u-1')).rejects.toThrow(/disk full/);
    expect(state.discarded).toEqual([]);
  });

  test('envelope shape: schema_version, fresh id, filename, asset_index, translator_schema_version', async () => {
    const { deps } = makeMockDeps({
      uuid: () => 'fixed-id',
    });
    const u = createModuleUploader(deps);
    const result = await u.upload(new Uint8Array(0), 'mybook.risum', 'u-1');
    expect(result.envelope.schema_version).toBe(1);
    expect(result.envelope.id).toBe('fixed-id');
    expect(result.envelope.filename).toBe('mybook.risum');
    expect(result.envelope.translator_schema_version).toBe(5);
    expect(result.envelope.asset_index).toEqual({});
  });
});

describe('createModuleUploader: pairing + journal', () => {
  test('decoded assets > paired assets => warn about dropped count', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', '']]; // only 1 manifest entry
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([1]), new Uint8Array([2])] }, // 2 bytes
      parse: { success: true, data: body },
    });
    const u = createModuleUploader(deps);
    await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.warns.some((w) => w.includes("couldn't be paired"))).toBe(true);
  });

  test('appendToJournal called with uploaded image ids', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([1])] },
      parse: { success: true, data: body },
    });
    const u = createModuleUploader(deps);
    await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.journalAppends).toHaveLength(1);
    expect(state.journalAppends[0]!.ids).toEqual(['bimg-1-0']);
  });

  test('zero assets => no upload calls, no journal flushes', async () => {
    const { deps, state } = makeMockDeps();
    const u = createModuleUploader(deps);
    await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.uploadOneCalls).toHaveLength(0);
    expect(state.uploadManyCalls).toHaveLength(0);
    expect(state.journalAppends).toHaveLength(0);
  });
});

describe('createModuleUploader: progress emission', () => {
  test('emits at least one progress frame after asset upload', async () => {
    const body = defaultModuleBody();
    body.assets = [['a.png', '', '']];
    const { deps, state } = makeMockDeps({
      decoded: { module: {}, assets: [new Uint8Array([1])] },
      parse: { success: true, data: body },
    });
    const u = createModuleUploader(deps);
    await u.upload(new Uint8Array(0), 'm.risum', 'u-1');
    expect(state.progressFrames.length).toBeGreaterThan(0);
    const last = state.progressFrames[state.progressFrames.length - 1]!;
    expect(last.frame.phase).toBe('uploading_assets');
    expect(last.userId).toBe('u-1');
  });
});


describe('module import cancellation', () => {
  test('stops between asset batches, waits for journaling, and removes every uploaded image', async () => {
    const abort = new AbortController();
    const body = defaultModuleBody();
    const names = Array.from({ length: 65 }, (_, i) => `asset-${i}`);
    body.assets = names.map(name => [name, '', '']);
    const { deps, state } = makeMockDeps({ parse: { success: true, data: body } });
    let batches = 0;
    let cleanup: readonly string[] = [];
    let saved = false;
    const uploader = createModuleUploader({ ...deps,
      uploadImageMany: async items => { batches++; abort.abort(); return items.map((_, i) => ({ id: `image-${i}` })); },
      discardUploads: async (uid, moduleId, ids) => {
        expect(uid).toBe('user'); expect(moduleId).toBe('uuid-1');
        expect(state.journalAppends.flatMap(item => item.ids)).toEqual([...ids]);
        cleanup = ids;
      },
    });
    await expect(uploader.uploadSource({ module: body, assetCount: 65,
      readAsset: async () => Uint8Array.of(1),
    }, 'module.risum', 'user', { signal: abort.signal, beginSave: () => { saved = true; } })).rejects.toMatchObject({ name: 'AbortError' });
    expect(batches).toBe(1); expect(cleanup).toHaveLength(64); expect(saved).toBe(false);
    expect(state.syncWorldBookCalls).toHaveLength(0); expect(state.writeEnvelopeCalls).toHaveLength(0);
  });

  test('stops a sequential source before sending a partially read batch', async () => {
    const abort = new AbortController();
    const body = defaultModuleBody(); body.assets = [['asset', '', '']];
    const { deps, state } = makeMockDeps({ parse: { success: true, data: body } });
    await expect(createModuleUploader(deps).uploadSource({ module: body, assetCount: 1,
      readAsset: async () => { abort.abort(); return Uint8Array.of(1); },
    }, 'module.risum', 'user', { signal: abort.signal, beginSave: () => {} })).rejects.toMatchObject({ name: 'AbortError' });
    expect(state.uploadManyCalls).toHaveLength(0); expect(state.writeEnvelopeCalls).toHaveLength(0);
  });

  test('removes an icon returned by an in-flight upload before cancellation', async () => {
    const abort = new AbortController(); let cleaned: readonly string[] = [];
    const { deps, state } = makeMockDeps({ decoded: { module: {}, assets: [], icon: { data: Uint8Array.of(1), ext: 'png' } },
      uploadOne: async () => { abort.abort(); return { id: 'icon' }; },
    });
    const uploader = createModuleUploader({ ...deps, discardUploads: async (_uid, _id, ids) => { cleaned = ids; } });
    await expect(uploader.upload(Uint8Array.of(1), 'module.risum', 'user', { signal: abort.signal, beginSave: () => {} })).rejects.toMatchObject({ name: 'AbortError' });
    expect(cleaned).toEqual(['icon']); expect(state.writeEnvelopeCalls).toHaveLength(0);
  });

  test('reports cancellation cleanup failures instead of claiming success', async () => {
    const abort = new AbortController();
    const { deps } = makeMockDeps();
    const uploader = createModuleUploader({ ...deps, discardUploads: async () => { throw new Error('cleanup failed'); } });
    await expect(uploader.uploadSource({ module: {}, assetCount: 0, readAsset: async () => undefined,
      finish: async () => { abort.abort(); return 0; },
    }, 'module.risum', 'user', { signal: abort.signal, beginSave: () => {} })).rejects.toThrow('cleanup failed');
  });
});
