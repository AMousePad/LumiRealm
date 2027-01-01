import { expect, test } from 'bun:test';
import { consumeOwnCharacterEdit, expectCharacterEdit } from '../../../src/state/characters/own-character-edit.js';
import { createModulePushes, type ModulePushesDeps } from '../../../src/state/modules/module-pushes.js';

test('translated toggles of a character are added to the stored ones', async () => {
  const data = { translations: { en: { name: 'Name', toggles: { a: 'A' } } } };
  const written: unknown[] = [];
  const pushes = createModulePushes({
    translateLang: 'en', readLumirealm: async () => ({ data }), writeLumirealm: async (_id: string, next: unknown) => { written.push(next); },
    log: { info() {}, warn() {} }, errMsg: String,
  } as unknown as ModulePushesDeps);
  await pushes.persistCharacterTranslation('u', { type: 'cache_character_translation', characterId: 'c', lang: 'en', toggles: [{ original: 'b', translated: 'B' }] });
  expect(written).toEqual([{ translations: { en: { name: 'Name', toggles: { a: 'A', b: 'B' } } } }]);
});

test('caching a translation does not hide the next outside edit of the character', async () => {
  const pushes = createModulePushes({
    translateLang: 'en', readLumirealm: async () => ({ data: {} }),
    // The stored write announces itself once, like the real one.
    writeLumirealm: async (id: string) => { expectCharacterEdit(id); },
    log: { info() {}, warn() {} }, errMsg: String,
  } as unknown as ModulePushesDeps);
  await pushes.persistCharacterTranslation('u', { type: 'cache_character_translation', characterId: 'echo', lang: 'en', toggles: [{ original: 'b', translated: 'B' }] });
  expect([consumeOwnCharacterEdit('echo'), consumeOwnCharacterEdit('echo')]).toEqual([true, false]);
});
