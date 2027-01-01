import { expect, test } from 'bun:test';
import { mapLoreBook } from '../../src/core/mappers/lorebook.js';
import { computeEntrySourceHash } from '../../src/core/mappers/lorebook-hash.js';
import { loreBookSchema } from '../../src/core/schemas/lorebook.js';
import { CHARACTER_MIGRATIONS, type CharacterMigrationStepArgs, type MigrationDeps } from '../../src/migrations/character.js';
import { MODULE_MIGRATIONS, type ModuleMigrationDeps } from '../../src/migrations/module.js';
import type { ModuleEnvelope } from '../../src/state/modules/modules-store.js';

const source = loreBookSchema.parse({ key: 'pilot', secondkey: 'sky, sea', selective: true, content: 'Profile', insertorder: 780 });
const plain = loreBookSchema.parse({ ...source, secondkey: '', content: 'Plain' });
const projected = mapLoreBook([source, plain], { worldBookId: 'book' });
type Row = (typeof projected)[number];
const stamp = (row: Row): Row => ({ ...row, extensions: { ...row.extensions, _risu_source_hash: computeEntrySourceHash(row as never) } });
const imported = stamp({ ...projected[0]!, selective_logic: 0 });
const current = projected[0]!.extensions._risu_source_hash;

async function migrate(version: number, rows: Row[], projection: readonly Row[] = projected): Promise<Row[]> {
  const args = { characterId: 'c', userId: 'u', envelope: {}, newBundle: { worldBookEntries: projection } } as unknown as CharacterMigrationStepArgs;
  const deps = {
    getCharacterWorldBookIds: async () => ['book'],
    listWorldBookEntries: async () => structuredClone(rows),
    updateWorldBookEntryActivation: async (id: string, patch: Partial<Row>) => { rows = rows.map(row => row.id === id ? { ...row, ...patch } : row); },
    log: { info() {}, warn() {}, error() {} },
  } as unknown as MigrationDeps;
  await CHARACTER_MIGRATIONS.find(step => step.version === version)!.apply(args, deps);
  return rows;
}

test('only entries with secondary keys import as any-key and change their source hash', () => {
  expect(projected.map(row => row.selective_logic)).toEqual([2, 0]);
  expect(mapLoreBook([loreBookSchema.parse({ ...source, selective: false })], { worldBookId: 'b' })[0]!.selective_logic).toBe(0);
});

test('an imported entry is updated and keeps its edits', async () => {
  const [row] = await migrate(29, [{ ...imported, content: 'Edited', disabled: true }]);
  expect(row).toMatchObject({ selective_logic: 2, content: 'Edited', disabled: true });
  expect(row!.extensions._risu_source_hash).toBe(current as string);
});

test('a mode chosen by the user, native rows and module rows stay as they are', async () => {
  const rows = [
    { ...imported, id: 'chosen', selective_logic: 3 },
    { ...imported, id: 'native', extensions: {} },
    { ...imported, id: 'module', extensions: { ...imported.extensions, _risu_module_id: 'm' } },
    { ...projected[1]!, id: 'plain' },
  ] as Row[];
  expect(await migrate(29, rows)).toEqual(rows);
});

test('cards from before the greeting and priority upgrades still pass through all of them', async () => {
  let rows = [stamp({ ...projected[0]!, selective_logic: 0, priority: 0, exclude_greeting: false })];
  for (const version of [15, 26, 29]) rows = await migrate(version, rows);
  expect(rows[0]).toMatchObject({ selective_logic: 2, priority: 780, exclude_greeting: true });
  expect(rows[0]!.extensions._risu_source_hash).toBe(current as string);
});

test('module entries are updated only for their own module', async () => {
  const env = { id: 'module', installed_world_book_id: 'book', module: { lorebook: [source] } } as unknown as ModuleEnvelope;
  const owned = { ...imported, extensions: { ...imported.extensions, _risu_module_id: 'module' } };
  const patches: unknown[] = [];
  const deps = {
    listWorldBookEntries: async () => [owned, imported],
    updateWorldBookEntryActivation: async (_id: string, patch: { selective_logic?: number }) => { patches.push(patch.selective_logic); },
  } as unknown as ModuleMigrationDeps;
  await MODULE_MIGRATIONS.find(step => step.version === 22)!.apply({ env }, deps);
  expect(patches).toEqual([2]);
});
