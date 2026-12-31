import { expect, test } from 'bun:test';
import { migrateCharacterIfNeeded, type MigrationDeps } from '../../src/migrations/character.js';
import { migrateModuleIfNeeded, type ModuleMigrationDeps } from '../../src/migrations/module.js';
import { buildLumirealmData } from '../../src/payload/codec.js';
import { translateFromStoredSource } from '../../src/core/pipeline/translate.js';
import type { ModuleEnvelope } from '../../src/state/modules/modules-store.js';

const log = { info: () => {}, warn: () => {}, error: () => {} };
const failOnce = () => {
  let calls = 0;
  return async () => ({ scanned: 1, updated: 0, failed: calls++ === 0 ? 1 : 0 });
};

test('a card stays below the wrapper migration until every row was updated', async () => {
  const source = { card: { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Card' } }, module: null };
  const payload = translateFromStoredSource(structuredClone(source), { mode: 'full' }).risuPayload!;
  const envelope = buildLumirealmData(payload, 'old', [], {}, {}, 1, {},
    { schema_version: 1, captured_at: 1, ...source, path_to_image_id: {} }, 24);
  const stamps: unknown[] = [];
  const result = await migrateCharacterIfNeeded({ characterId: 'ch1', characterName: 'Card', userId: 'u1', envelope }, {
    extensionVersion: 'current', log, applyCharacterRegexRowPatch: failOnce(),
    getCharacterWorldBookIds: async () => [],
    writeEnvelope: async (_id: string, data: { translator_schema_version?: number }) => { stamps.push(data.translator_schema_version); },
  } as unknown as MigrationDeps);

  expect(result).toMatchObject({ kind: 'failed', partialAt: 24 });
  expect(stamps).toEqual([]);
});

test('a module stays below the wrapper migration until every row was updated', async () => {
  const stamps: unknown[] = [];
  const result = await migrateModuleIfNeeded({
    schema_version: 1, id: 'mod', filename: 'mod.risum', uploaded_at: 1, asset_index: {}, translator_schema_version: 18,
    module: { id: 'mod', name: 'Mod', description: '' } as ModuleEnvelope['module'],
  }, {
    log, applyModuleRegexRowPatch: failOnce(),
    writeEnvelope: async (env: ModuleEnvelope) => { stamps.push(env.translator_schema_version); },
  } as unknown as ModuleMigrationDeps);

  expect(result).toMatchObject({ kind: 'failed', partialAt: 18 });
  expect(stamps).toEqual([]);
});
