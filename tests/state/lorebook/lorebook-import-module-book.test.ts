import { expect, test } from 'bun:test';
import { createLorebookImporter, type LorebookImporterDeps } from '../../../src/state/lorebook/lorebook-import.js';
import { parseDirectLorebook } from '../../../src/payload/lorebook-direct-import.js';
import { mapLoreBook } from '../../../src/core/mappers/lorebook.js';

async function importInto(worldBookIds: readonly string[]) {
  const writes: string[] = [];
  const links: string[][] = [];
  const importer = createLorebookImporter({
    readLumirealm: async () => ({
      character: { id: 'ch1', name: 'Card', world_book_ids: worldBookIds },
      data: { user_overrides: { attached_module_world_books: { mod: 'module-book' } } },
      risuai: {},
    }),
    createWorldBook: async () => ({ id: 'created-book' }),
    updateCharacterWorldBookIds: async (_id: string, ids: readonly string[]) => { links.push([...ids]); },
    createWorldBookEntry: async (bookId: string) => { writes.push(bookId); },
    send: () => {}, log: { info: () => {}, warn: () => {} }, errMsg: String,
    parseDirectLorebook, mapLoreBook,
  } as unknown as LorebookImporterDeps);
  const json = JSON.stringify({ type: 'risu', ver: 1, data: [{
    key: 'k', secondkey: '', insertorder: 100, comment: 'entry', content: 'text', mode: 'normal', alwaysActive: false, selective: false,
  }] });
  await importer.handle({ type: 'import_lorebook', characterId: 'ch1', json }, 'u1');
  return { writes, links };
}

test('importing lore into a character never writes into an attached module book', async () => {
  expect(await importInto(['module-book'])).toEqual({
    writes: ['created-book'], links: [['module-book', 'created-book']],
  });
  expect(await importInto(['module-book', 'own-book'])).toEqual({ writes: ['own-book'], links: [] });
});
