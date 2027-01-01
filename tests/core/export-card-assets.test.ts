import { expect, test } from 'bun:test';
import { buildCharacterArchivePlan } from '../../src/core/export/character-archive.js';

test('a background asset of a PNG card is exported', () => {
  const plan = buildCharacterArchivePlan({
    characterId: 'c',
    data: {
      payload: { triggers: [], additional_assets: [], emotion_images: [], background_html: null, utility_bot: false },
      source: {
        card: { data: { assets: [{ type: 'background', name: 'room', uri: '__asset:3', ext: 'png' }] } },
        path_to_image_id: { 3: 'image-3' },
      },
      user_overrides: {},
    },
    character: { name: 'Ada' },
    worldBookEntries: [],
    liveRegex: [],
    assetIndex: {},
    emotionIndex: {},
    avatarImageId: null,
    extensionVersion: 'test',
  });
  expect(plan.missingAssets).toEqual([]);
  expect(plan.entries.filter((entry) => entry.kind === 'image').map((entry) => entry.imageId)).toEqual(['image-3']);
});
