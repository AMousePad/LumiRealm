import { expect, test } from 'bun:test';
import { buildCharacterArchivePlan } from '../../src/core/export/character-archive.js';

test('every image of a same-named asset is exported', () => {
  const plan = buildCharacterArchivePlan({
    characterId: 'c',
    data: {
      payload: {
        triggers: [], emotion_images: [], background_html: null, utility_bot: false,
        additional_assets: [{ name: 'pose', ext: 'png' }, { name: 'pose', ext: 'png' }],
      },
      user_overrides: {},
    },
    character: { name: 'Ada' },
    worldBookEntries: [],
    liveRegex: [],
    assetIndex: { pose: { imageIds: ['one', 'two'], ext: 'png' } },
    emotionIndex: {},
    avatarImageId: null,
    extensionVersion: 'test',
  });
  expect(plan.entries.filter((entry) => entry.kind === 'image').map((entry) => entry.imageId)).toEqual(['one', 'two']);
  const card = JSON.parse((plan.entries.find((entry) => entry.path === 'card.json') as { text: string }).text);
  expect(card.data.assets.map((asset: { name: string }) => asset.name)).toEqual(['pose', 'pose']);
  expect(new Set(card.data.assets.map((asset: { uri: string }) => asset.uri)).size).toBe(2);
});
