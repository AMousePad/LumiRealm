import { afterAll, expect, test } from 'bun:test';
import { translateFromStoredSource } from '../../src/core/pipeline/translate.js';
import { CURRENT_CHARACTER_SCHEMA_VERSION } from '../../src/migrations/character.js';
import { CURRENT_MODULE_SCHEMA_VERSION } from '../../src/migrations/module.js';
import { createMigrationsRunner, type MigrationsFactoryDeps } from '../../src/migrations/runner.js';
import { buildLumirealmData } from '../../src/payload/codec.js';
import type { LumirealmCharacterData } from '../../src/core/payload/types.js';
import { MODULE_SCHEMA_VERSION, type ModuleEnvelope } from '../../src/state/modules/modules-store.js';

const previous = (globalThis as { spindle?: unknown }).spindle;
afterAll(() => { (globalThis as { spindle?: unknown }).spindle = previous; });

const base = {
  extensionVersion: 'current', currentModuleSchemaVersion: CURRENT_MODULE_SCHEMA_VERSION, translatorMigrationChecked: new Set<string>(),
  charactersAttachedTo: async () => [], invalidateActiveForCharacter: () => {}, toastFor: () => {}, send: () => {},
  log: { info: () => {}, warn: () => {}, error: () => {} }, errMsg: String,
};

function characterData(): LumirealmCharacterData {
  const source = { card: { spec: 'chara_card_v3', spec_version: '3.0', data: {
    name: 'Card', extensions: { risuai: { triggerscript: [{
      type: 'output', conditions: [], effect: [{ type: 'triggerlua', code: 'onOutput = function() end' }],
    }] } },
  } }, module: null };
  const payload = translateFromStoredSource(structuredClone(source), { mode: 'full' }).risuPayload!;
  return buildLumirealmData({ ...payload, triggers: [] }, 'old', [], {}, {}, 1, {},
    { schema_version: 1, captured_at: 1, ...source, path_to_image_id: {} }, CURRENT_CHARACTER_SCHEMA_VERSION - 1);
}

test('a character migration keeps edits made after its snapshot was taken', async () => {
  const snapshot = characterData();
  let stored: LumirealmCharacterData = {
    ...snapshot,
    user_overrides: { attached_module_ids: ['mod'] },
    asset_index: { added: { imageIds: ['image-1'] } },
    payload: { ...snapshot.payload, background_html_source: '<b>mine</b>' },
  };
  const runner = createMigrationsRunner({
    ...base,
    writeLumirealm: async (_id: string, data: LumirealmCharacterData) => { stored = data; },
    updateLumirealm: async (_id: string, _user: string, mutate: (data: LumirealmCharacterData) => LumirealmCharacterData) =>
      (stored = mutate(stored)),
  } as unknown as MigrationsFactoryDeps);

  expect(await runner.runCharacterMigration('ch1', 'Card', 'u1', snapshot, { silent: true })).toBe('migrated');

  expect(stored.translator_schema_version).toBe(CURRENT_CHARACTER_SCHEMA_VERSION);
  expect(stored.payload.triggers).toHaveLength(1);
  expect(stored.user_overrides).toEqual({ attached_module_ids: ['mod'] });
  expect(stored.asset_index).toEqual({ added: { imageIds: ['image-1'] } });
  expect(stored.payload.background_html_source).toBe('<b>mine</b>');
});

function moduleRun(during: (stored: ModuleEnvelope) => ModuleEnvelope | null) {
  let stored: ModuleEnvelope | null = {
    schema_version: MODULE_SCHEMA_VERSION, id: 'mod', filename: 'mod.risum', uploaded_at: 1, asset_index: {},
    module: { id: 'mod', name: 'Mod', description: '' } as ModuleEnvelope['module'],
    translator_schema_version: CURRENT_MODULE_SCHEMA_VERSION - 1,
  };
  (globalThis as { spindle?: unknown }).spindle = { regex_scripts: { list: async () => {
    if (stored) stored = during(stored);
    return { data: [], total: 0 };
  } } };
  const runner = createMigrationsRunner({
    ...base,
    readModuleEnvelope: async () => stored,
    writeModuleEnvelope: async (_user: string, env: ModuleEnvelope) => { stored = env; },
  } as unknown as MigrationsFactoryDeps);
  return { run: () => runner.runModuleMigration('mod', 'u1'), stored: () => stored };
}

test('a module migration keeps an asset added while it ran', async () => {
  const migration = moduleRun((env) => ({ ...env, asset_index: { added: { imageId: 'image-1' } } }));
  expect(await migration.run()).toEqual({ ok: true });
  expect(migration.stored()).toMatchObject({
    translator_schema_version: CURRENT_MODULE_SCHEMA_VERSION, asset_index: { added: { imageId: 'image-1' } },
  });
});

test('a module deleted while it was migrating is not written back', async () => {
  const migration = moduleRun(() => null);
  expect(await migration.run()).toEqual({ ok: false });
  expect(migration.stored()).toBeNull();
});
