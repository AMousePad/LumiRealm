import { expect, test } from 'bun:test';
import { createModulePushes, type ModulePushesDeps } from '../../../src/state/modules/module-pushes.js';
import { readLumirealm, writeLumirealm, type SpindleCharactersApi } from '../../../src/state/characters/lumirealm-character.js';
import { consumeOwnCharacterEdit } from '../../../src/state/characters/own-character-edit.js';

test('caching a translation does not hide the next edit made outside the extension', async () => {
  const id = 'translated-character';
  let editedEvents = 0;
  const api = {
    get: async () => ({ id, name: 'Card', extensions: { lumirealm: { schema_version: 1, regex_scripts: [], asset_index: {} } } }),
    update: async () => { editedEvents++; return { id, name: 'Card' }; },
  } as unknown as SpindleCharactersApi;
  const pushes = createModulePushes({
    translateLang: 'en', log: { info: () => {}, warn: () => {} }, errMsg: String,
    readLumirealm: (characterId: string, userId: string) => readLumirealm(api, characterId, userId),
    writeLumirealm: (characterId: string, data: never, userId: string) => writeLumirealm(api, characterId, data, userId),
    listCards: async () => [], pushCards: () => {},
  } as unknown as ModulePushesDeps);

  await pushes.persistCharacterTranslation('u1', { type: 'cache_character_translation', characterId: id, lang: 'en', name: 'Name' });

  expect(editedEvents).toBe(1);
  expect(consumeOwnCharacterEdit(id)).toBe(true);
  expect(consumeOwnCharacterEdit(id)).toBe(false);
});
