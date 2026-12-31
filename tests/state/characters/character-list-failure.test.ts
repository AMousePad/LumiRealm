import { afterAll, expect, test } from 'bun:test';
import { listLumirealmCharacters, type CharacterDTOLike, type SpindleCharactersApi } from '../../../src/state/characters/lumirealm-character.js';
import { createOrphanDetectBuilders, type OrphanDetectBuildersDeps } from '../../../src/state/maintenance/orphan-detect-builders.js';
import { createOrphanHandlers } from '../../../src/handlers/orphan.js';
import { createMassMigrationsRunner, type MassMigrationsDeps } from '../../../src/migrations/mass.js';
import type { HandlerCallCtx } from '../../../src/handlers/types.js';

const previous = (globalThis as { spindle?: unknown }).spindle;
afterAll(() => { (globalThis as { spindle?: unknown }).spindle = previous; });

const log = { info: () => {}, warn: () => {} };
const character = (id: string): CharacterDTOLike => ({
  id, name: id, image_id: null,
  extensions: { lumirealm: {
    schema_version: 1, user_overrides: {}, regex_scripts: [], payload: {}, emotion_index: {},
    asset_index: { art: { imageIds: [`image-${id}`] } },
  } },
});
const library = Array.from({ length: 201 }, (_, index) => character(`c${index}`));
const api = (failAt: number): SpindleCharactersApi => ({
  get: async () => null,
  update: async () => { throw new Error('unused'); },
  list: async (options) => {
    const offset = options?.offset ?? 0;
    if (offset >= failAt) throw new Error('database is locked');
    return { data: library.slice(offset, offset + 200), total: library.length };
  },
});

test('image cleanup deletes nothing when the character list is incomplete', async () => {
  const deleted: string[] = [];
  (globalThis as { spindle?: unknown }).spindle = { characters: { get: async () => null } };
  const builders = createOrphanDetectBuilders({
    journalStorage: () => ({ list: async () => [] }),
    listLumirealmCharacters: (userId: string) => listLumirealmCharacters(api(200), userId, { paginate: true }),
    listModuleStore: async () => [],
    readModuleEnvelope: async () => null,
    log, errMsg: String,
  } as unknown as OrphanDetectBuildersDeps);
  const handlers = createOrphanHandlers({
    assetUploadsInFlightRef: { current: 0 },
    scanOrphanedImages: async () => { throw new Error('unused'); },
    buildOrphanDetectDeps: builders.buildOrphanDetectDeps,
    getImage: async () => ({ owner_chat_id: null }),
    deleteImageIds: async (ids) => { deleted.push(...ids); return { deleted: ids.length, absent: 0, failed: 0 }; },
    emitOperationProgress: () => {},
    log, errMsg: String,
  });
  const replies: { error?: string }[] = [];

  await handlers.delete_orphan_assets(
    { type: 'delete_orphan_assets', imageIds: ['image-c200'] },
    { userId: 'u1', send: (message: unknown) => { replies.push(message as { error?: string }); } } as unknown as HandlerCallCtx,
  );

  expect(deleted).toEqual([]);
  expect(replies[0]?.error).toContain('database is locked');
});

test('a migration is not marked done when characters could not be listed', async () => {
  const files = new Map<string, unknown>();
  (globalThis as { spindle?: unknown }).spindle = { userStorage: {
    getJson: async (path: string) => files.get(path) ?? null,
    setJson: async (path: string, value: unknown) => { files.set(path, value); },
  } };
  const runner = createMassMigrationsRunner({
    getMissingPermissions: () => [],
    listLumirealmCharacters: (userId: string) => listLumirealmCharacters(api(0), userId, { paginate: true }),
    toastFor: () => {}, log, errMsg: String,
  } as unknown as MassMigrationsDeps);

  await expect(runner.runVarScopeMigrationIfNeeded('u1')).rejects.toThrow('database is locked');
  expect([...files]).toEqual([]);
});
