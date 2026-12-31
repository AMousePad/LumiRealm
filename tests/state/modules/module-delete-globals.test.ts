import { expect, test } from 'bun:test';
import {
  MODULE_SCHEMA_VERSION,
  deleteModule,
  readGlobalModuleArtifacts,
  readGlobalModuleIds,
  writeEnvelope,
  writeGlobalModuleArtifacts,
  writeGlobalModuleIds,
  type ModuleEnvelope,
  type UserStorageLike,
} from '../../../src/state/modules/modules-store.js';

function memoryStorage(): UserStorageLike {
  const files = new Map<string, string>();
  return {
    getJson: async (path: string, options?: { fallback?: unknown }) => {
      const raw = files.get(path);
      if (raw !== undefined) return JSON.parse(raw);
      if (options && 'fallback' in options) return options.fallback;
      throw new Error(`Failed to parse JSON from ${path}`);
    },
    setJson: async (path: string, value: unknown) => { files.set(path, JSON.stringify(value)); },
    delete: async (path: string) => { files.delete(path); },
  } as unknown as UserStorageLike;
}

const envelope = (id: string): ModuleEnvelope => ({
  schema_version: MODULE_SCHEMA_VERSION, id, filename: `${id}.risum`, uploaded_at: 1,
  module: { id, name: id, description: '' } as ModuleEnvelope['module'], asset_index: {},
});

test('deleting one module keeps the other global modules and their artifact tracking', async () => {
  const storage = memoryStorage();
  for (const id of ['keep', 'unrelated', 'doomed']) await writeEnvelope(storage, 'u1', envelope(id));
  await writeGlobalModuleIds(storage, 'u1', ['keep', 'doomed']);
  await writeGlobalModuleArtifacts(storage, 'u1', 'keep', { regexScriptIds: ['row-1'], worldBookId: 'book-1' });

  await deleteModule(storage, 'u1', 'unrelated');
  expect(await readGlobalModuleIds(storage, 'u1')).toEqual(['keep', 'doomed']);

  await deleteModule(storage, 'u1', 'doomed');
  expect(await readGlobalModuleIds(storage, 'u1')).toEqual(['keep']);
  expect(await readGlobalModuleArtifacts(storage, 'u1', 'keep')).toEqual({ regexScriptIds: ['row-1'], worldBookId: 'book-1' });
});
