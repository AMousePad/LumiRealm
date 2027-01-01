import { describe, test, expect } from 'bun:test';
import type { ImportResult } from '../../src/payload/import.js';

describe('ImportResult type contract', () => {
  test('createdWorldBookIds is a required readonly string array on the type', () => {
    const fixture: ImportResult = {
      characterId: 'c1',
      characterName: 'Reimu',
      lumirealm: {
        schema_version: 1,
        imported_at: 0,
        extension_version: 'test',
        translator_version: 'test',
        payload: {
          triggers: [],
          lua_scripts: [],
          at_actions: [],
          additional_assets: [],
          emotion_images: [],
          background_html: null,
          utility_bot: false,
          scriptstate_defaults: {},
          requires: { lua: false, lowLevelAccess: false, hostFeatures: [] },
        },
        asset_index: {},
        emotion_index: {},
        regex_scripts: [],
        user_overrides: {},
      },
      imageIds: [],
      pendingRegexScripts: [],
      warnings: [],
      createdWorldBookIds: ['wb-A'],
      pendingSvgRasters: [],
    };
    expect(fixture.createdWorldBookIds).toEqual(['wb-A']);
    const empty: ImportResult = { ...fixture, createdWorldBookIds: [] };
    expect(empty.createdWorldBookIds).toEqual([]);
  });
});
