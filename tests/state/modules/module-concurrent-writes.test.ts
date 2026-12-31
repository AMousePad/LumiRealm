import { expect, test } from 'bun:test';
import { createModulePushes, type ModulePushesDeps } from '../../../src/state/modules/module-pushes.js';
import { createAssetTriggerMutate, type AssetTriggerMutateDeps } from '../../../src/state/viewer/asset-trigger-mutate.js';
import {
  MODULE_SCHEMA_VERSION, listModules, readEnvelope, readGlobalModuleArtifacts, readGlobalModuleIds, writeEnvelope,
  writeGlobalModuleArtifacts, type ModuleEnvelope, type UserStorageLike,
} from '../../../src/state/modules/modules-store.js';

/** Each call yields once, as the host request/reply pair does. */
function memoryStorage(): UserStorageLike {
  const files = new Map<string, string>();
  return {
    getJson: async (path: string, options?: { fallback?: unknown }) => {
      await Bun.sleep(0);
      const raw = files.get(path);
      if (raw !== undefined) return JSON.parse(raw);
      if (options && 'fallback' in options) return options.fallback;
      throw new Error(`Failed to parse JSON from ${path}`);
    },
    setJson: async (path: string, value: unknown) => { await Bun.sleep(0); files.set(path, JSON.stringify(value)); },
  } as unknown as UserStorageLike;
}

const envelope = (id: string): ModuleEnvelope => ({
  schema_version: MODULE_SCHEMA_VERSION, id, filename: `${id}.risum`, uploaded_at: 1,
  module: { id, name: id, description: '' } as ModuleEnvelope['module'], asset_index: {},
});

function services(storage: UserStorageLike) {
  const shared = {
    readModuleEnvelope: (userId: string, id: string) => readEnvelope(storage, userId, id),
    writeModuleEnvelope: async (userId: string, env: ModuleEnvelope) => { await writeEnvelope(storage, userId, env); },
    log: { info: () => {}, warn: () => {}, trace: () => {} }, errMsg: String,
  };
  return {
    pushes: createModulePushes({
      ...shared, translateLang: 'en', listModuleStore: (userId: string) => listModules(storage, userId),
      readGlobalModuleIds: (userId: string) => readGlobalModuleIds(storage, userId),
      listLumirealmCharacters: async () => [], send: () => {},
    } as unknown as ModulePushesDeps),
    assets: createAssetTriggerMutate({ ...shared, pushModules: async () => {} } as unknown as AssetTriggerMutateDeps),
  };
}

test('modules saved at the same time both stay in the library', async () => {
  const storage = memoryStorage();
  await Promise.all([writeEnvelope(storage, 'u1', envelope('a')), writeEnvelope(storage, 'u1', envelope('b'))]);
  expect((await listModules(storage, 'u1')).map((entry) => entry.id).sort()).toEqual(['a', 'b']);
});

test('recording artifacts of two global modules at once keeps both', async () => {
  const storage = memoryStorage();
  await Promise.all([
    writeGlobalModuleArtifacts(storage, 'u1', 'a', { regexScriptIds: ['row-a'] }),
    writeGlobalModuleArtifacts(storage, 'u1', 'b', { worldBookId: 'book-b' }),
  ]);
  expect((await readGlobalModuleArtifacts(storage, 'u1', 'a')).regexScriptIds).toEqual(['row-a']);
  expect((await readGlobalModuleArtifacts(storage, 'u1', 'b')).worldBookId).toBe('book-b');
});

test('an asset edit survives a translation saved for the same module', async () => {
  const storage = memoryStorage();
  await writeEnvelope(storage, 'u1', envelope('m'));
  const { pushes, assets } = services(storage);

  await Promise.all([
    assets.mutateAssetIndex({
      type: 'add_assets', source: { kind: 'module', moduleId: 'm' }, entries: [{ assetName: 'art', imageId: 'image-1' }],
    }, 'u1'),
    pushes.persistModuleTranslation('u1', { type: 'cache_module_translation', moduleId: 'm', lang: 'en', name: 'M' }),
  ]);

  const saved = await readEnvelope(storage, 'u1', 'm');
  expect(saved?.asset_index['art']?.imageId).toBe('image-1');
  expect(saved?.translations?.['en']?.name).toBe('M');
});
