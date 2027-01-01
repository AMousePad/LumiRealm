import { expect, test } from 'bun:test';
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
