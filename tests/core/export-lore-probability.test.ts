import { expect, test } from 'bun:test';
import { reconcileLoreEntries } from '../../src/core/export/lore-back-projection.js';
import { mapLoreBookEntry } from '../../src/core/mappers/lorebook.js';
import type { LoreBook } from '../../src/core/schemas/lorebook.js';

const uuid = () => 'id';
const exportEdited = (source: Partial<LoreBook>): LoreBook => {
  const lore = {
    key: 'k', secondkey: '', insertorder: 1, comment: 'c', content: 'old', mode: 'normal',
    alwaysActive: false, selective: false, ...source,
  } as LoreBook;
  const live = { ...mapLoreBookEntry(lore, 'wb', new Map(), 0, uuid), content: 'new' };
  return reconcileLoreEntries([lore], [live], uuid).entries[0]!;
};

test('an edited entry with a probability decorator rolls once', () => {
  const exported = exportEdited({ content: '@@probability 50\nold' });
  expect(exported.content).toBe('@@probability 50\nnew');
  expect(exported.activationPercent).toBeUndefined();
});

test('an edited entry with an activation percent keeps it', () => {
  expect(exportEdited({ activationPercent: 50 })).toMatchObject({ content: 'new', activationPercent: 50 });
});
