import { afterAll, expect, test } from 'bun:test';
import { mergeUserOverrides, updateLumirealm, type SpindleCharactersApi } from '../../../src/state/characters/lumirealm-character.js';
import { createWorldBookOps, type WorldBookOpsDeps } from '../../../src/state/lorebook/world-book-ops.js';

const previous = (globalThis as { spindle?: unknown }).spindle;
afterAll(() => { (globalThis as { spindle?: unknown }).spindle = previous; });

/** Each call yields once, as the host request/reply pair does, and extensions merge by top-level key. */
function host() {
  const row = {
    id: 'ch1', name: 'Card', world_book_ids: [] as string[],
    extensions: { lumirealm: { schema_version: 1, user_overrides: {}, regex_scripts: [], asset_index: {} } } as Record<string, unknown>,
  };
  const api = {
    get: async () => { await Bun.sleep(0); return structuredClone(row); },
    update: async (_id: string, input: { extensions?: Record<string, unknown>; world_book_ids?: string[] }) => {
      await Bun.sleep(0);
      if (input.extensions) row.extensions = { ...row.extensions, ...structuredClone(input.extensions) };
      if (input.world_book_ids) row.world_book_ids = [...input.world_book_ids];
      return structuredClone(row);
    },
  } as unknown as SpindleCharactersApi;
  return { row, api };
}

test('overlapping envelope updates of one character keep both edits', async () => {
  const { row, api } = host();
  const record = (moduleId: string) => updateLumirealm(api, 'ch1', 'u1', (current) => ({
    ...current,
    user_overrides: mergeUserOverrides(current.user_overrides, {
      attached_module_regex_script_ids: {
        ...current.user_overrides.attached_module_regex_script_ids, [moduleId]: [`row-${moduleId}`],
      },
    }),
  }));

  await Promise.all([record('a'), record('b')]);

  expect((row.extensions.lumirealm as { user_overrides: unknown }).user_overrides).toEqual({
    attached_module_regex_script_ids: { a: ['row-a'], b: ['row-b'] },
  });
});

test('a failed update does not block the next one', async () => {
  const { api } = host();
  const failing = updateLumirealm(api, 'ch1', 'u1', () => { throw new Error('bad edit'); });
  const next = updateLumirealm(api, 'ch1', 'u1', (current) => current);
  await expect(failing).rejects.toThrow('bad edit');
  expect(await next).not.toBeNull();
});

test('overlapping world book links of one character keep both books', async () => {
  const { row, api } = host();
  (globalThis as { spindle?: unknown }).spindle = { characters: api };
  const ops = createWorldBookOps({ log: { info: () => {}, warn: () => {} }, errMsg: String } as unknown as WorldBookOpsDeps);

  await Promise.all([ops.addWorldBookToCharacter('ch1', 'book-a', 'u1'), ops.addWorldBookToCharacter('ch1', 'book-b', 'u1')]);

  expect(row.world_book_ids).toEqual(['book-a', 'book-b']);
});
