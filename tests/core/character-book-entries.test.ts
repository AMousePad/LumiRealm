import { expect, test } from 'bun:test';
import { buildCharacterArchivePlan } from '../../src/core/export/character-archive.js';
import { translateFromStoredSource } from '../../src/core/pipeline/translate.js';
import { decodeRisum } from '../../src/core/risum/codec.js';
import { latin1ToBytes } from '../../src/core/export/module-archive.js';

const card = () => ({ spec: 'chara_card_v3', data: { name: 'Card', character_book: { entries: [
  { keys: ['/dra(gon|ke)/i'], use_regex: true, content: 'regex', insertion_order: 1, name: 'Regex', case_sensitive: null },
  { keys: ['folder:a'], content: '', insertion_order: 1, name: 'Folder', mode: 'folder' },
  { keys: ['k'], content: 'depth', insertion_order: 1, name: 'Depth', folder: 'folder:a', extensions: { position: 4, depth: 2, role: 1 } },
  { keys: ['k'], secondary_keys: ['no'], selective: true, content: 'not', insertion_order: 1,
    extensions: { selectiveLogic: 2, useProbability: true, probability: 25 } },
] } } });

test('a card without an embedded module keeps every Risu lore field', () => {
  const rows = translateFromStoredSource({ card: card(), module: null }).worldBookEntries;
  expect(rows).toMatchObject([
    { comment: 'Regex', use_regex: true },
    { comment: 'Folder', disabled: true, extensions: { risu_mode: 'folder' } },
    { comment: 'Depth', position: 4, depth: 2, role: 'user', extensions: { risu_folder: 'folder:a' } },
    { selective: false, probability: 25, content: '@@exclude_keys no\nnot' },
  ]);
});

test('exporting that card untouched keeps them too', () => {
  const plan = buildCharacterArchivePlan({
    characterId: 'c', extensionVersion: '0', avatarImageId: null, assetIndex: {}, emotionIndex: {}, liveRegex: [],
    character: { name: 'Card' },
    data: { payload: { triggers: [], additional_assets: [], emotion_images: [], background_html: null, utility_bot: false },
      source: { card: card() }, user_overrides: {} },
    worldBookEntries: translateFromStoredSource({ card: card(), module: null }).worldBookEntries,
  });
  const risum = plan.entries.find((entry) => entry.path === 'module.risum') as { latin1: string };
  expect((decodeRisum(latin1ToBytes(risum.latin1)).module as { lorebook: unknown[] }).lorebook).toMatchObject([
    { useRegex: true }, { mode: 'folder' }, { folder: 'folder:a' }, { content: '@@exclude_keys no\n@@probability 25\nnot' },
  ]);
});
