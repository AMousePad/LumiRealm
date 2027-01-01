import { afterEach, expect, test } from 'bun:test';
import { fetchLorebookForCharacter } from '../../../src/state/lorebook/lorebook-fetch';
import { createActiveCardLoader, type ActiveCardLoaderDeps } from '../../../src/state/characters/active-card';
import { getActiveLorebook, getActiveLorebookByCharacter, hasActiveLorebookForCharacter, resetAllActiveLorebook, setActiveLorebook } from '../../../src/state/lorebook/lorebook-cache';
import type { ActiveCard } from '../../../src/interpreter/dispatch';

const globals = globalThis as unknown as { spindle?: unknown };
const original = globals.spindle;
afterEach(() => { globals.spindle = original; resetAllActiveLorebook(); });

const modules = [
  { worldBookId: 'global', comment: 'Global', key: 'one, two', secondkey: 'secondary', content: 'global content', insertorder: 17, alwaysActive: true, selective: true },
  { worldBookId: 'attached', comment: 'Attached', key: 'stale', content: 'stale attached' },
];
function host() {
  globals.spindle = { world_books: { entries: { list: async (bookId: string, opts: { userId: string }) => {
    expect(opts.userId).toBe('owner');
    return { data: [{ id: `${bookId}-row`, world_book_id: bookId, key: [bookId], content: `live ${bookId}`, comment: bookId,
      order_value: 12, extensions: { internal: { nested: true } } }] };
  } } } };
}

test('lorebook fetch combines character and live attached rows with global module lore', async () => {
  host();
  const source = await fetchLorebookForCharacter(['character', 'attached'], 'owner', modules);
  const rows = [...source.character, ...source.modules];
  expect(rows.map(row => row.content)).toEqual(['live character', 'global content', 'live attached']);
  expect(rows[1]).toMatchObject({ key: 'one, two', secondkey: 'secondary', content: 'global content', insertorder: 17, alwaysActive: true, selective: true });
  expect(rows.every(row => Object.values(row).every(value => value === null || typeof value !== 'object'))).toBe(true);
});

test.each(['card', 'lore', 'concurrent'])('a %s load publishes script defaults before returning', async stage => {
  globals.spindle = { chats: { get: async () => ({ metadata: {} }) } };
  const activeCardByChat = new Map<string, ActiveCard>();
  const defaults: string[] = [];
  let version = 'old';
  const first = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  let fetches = 0;
  const loader = createActiveCardLoader({
    activeCardByChat, worldBookIdsByCharacter: new Map(), translatorMigrationChecked: new Set(['character']),
    async readLumirealm() {
      const payload = { triggers: [], lua_scripts: [], scriptstate_defaults: { version } };
      if (version === 'old' && stage === 'card') { waiting.resolve(); await first.promise; }
      return { character: { id: 'character' }, data: { payload, user_overrides: { attached_module_ids: [] } } };
    },
    buildSyntheticStoredCard: (id: string, data: { payload: unknown }) =>
      ({ character_id: id, risuPayload: data.payload, asset_index: {}, emotion_index: {} }),
    preValidateRequires: () => ({ ok: true, degraded: [] }),
    hasActiveLorebookForCharacter, getActiveLorebookByCharacter, setActiveLorebook,
    async fetchLorebookForCharacter() {
      const content = version;
      fetches++;
      if (version === 'old' && stage !== 'card' && fetches === 1) { waiting.resolve(); await first.promise; }
      return { character: [{ content }], modules: [] };
    },
    setActiveScriptstateDefaults: (_chat: string, _id: string, values: { version: string }) => defaults.push(values.version),
    imageUrlFromId: () => '', setActiveAssetIndexes() {}, setActiveCharacterImage() {}, refreshPersonaImage() {},
    seedAuthorsNoteFromDepthPrompt() {}, backfillImageJournalIfMissing() {},
    log: { info() {}, debug() {}, warn() {}, error() {} }, errMsg: String,
  } as unknown as ActiveCardLoaderDeps);
  const read = () => loader.ensureActiveCardForChat('chat', 'character', 'owner');
  const old = read();
  await waiting.promise;
  if (stage === 'concurrent') {
    const second = read();
    await Bun.sleep(0);
    expect(fetches).toBe(1);
    first.resolve();
    expect(await second).toBe(await old);
    expect(defaults).toEqual(['old']);
    return;
  }
  version = 'new';
  if (stage === 'lore') expect(activeCardByChat.get('chat')?.ownerUserId).toBe('owner');
  loader.invalidatePending('character', 'owner');
  activeCardByChat.delete('chat');
  const updated = await read();
  if (!updated) throw new Error('Updated card unavailable');
  first.resolve();
  expect(await old).toBe(updated);
  expect(activeCardByChat.get('chat')).toBe(updated);
  expect(defaults).toEqual(['new']);
  expect(getActiveLorebook('chat')[0]?.content).toBe('new');
});

test('warm active-card cache repopulates CBS lore with module rows', async () => {
  host();
  const active = { ownerUserId: 'owner', card: { character_id: 'character', risuPayload: {
    extra: { runtime_module_lorebooks: { global: [modules[0]] } },
  } } } as unknown as ActiveCard;
  const loader = createActiveCardLoader({
    activeCardByChat: new Map([['chat', active]]), worldBookIdsByCharacter: new Map([['character', []]]),
    hasActiveLorebookForCharacter, getActiveLorebookByCharacter, setActiveLorebook, fetchLorebookForCharacter,
    log: { info() {}, debug() {}, warn() {}, error() {} }, errMsg: String,
  } as unknown as ActiveCardLoaderDeps);
  expect(await loader.ensureActiveCardForChat('chat', 'character', 'owner')).toBe(active);
  expect(getActiveLorebook('chat').map(row => row.content)).toEqual(['global content']);
});
