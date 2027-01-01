import { afterEach, expect, test } from 'bun:test';
import type { ActiveCard } from '../../../src/interpreter/dispatch';
import type { BackendToFrontend } from '../../../src/types/messages';
import { clearScreenDims, setScreenDims } from '../../../src/interpreter/screen-dims-cache';
import { createDisplayDelivery } from '../../../src/state/display/display-delivery';
import { recordPresetToggleValues, resetPresetToggleValues } from '../../../src/state/variables/preset-toggle-values';

const globals = globalThis as unknown as { spindle?: unknown };
const original = globals.spindle;
afterEach(() => {
  globals.spindle = original;
  clearScreenDims('owner');
  resetPresetToggleValues('a');
});

function fixture() {
  const card = (chatId: string) => ({
    chatId, ownerUserId: 'owner', lumirealm: { user_overrides: {} },
    card: { character_id: 'character', asset_index: { privateName: { imageIds: ['asset'] } }, emotion_index: {},
      risuPayload: { triggers: [], lua_scripts: [], at_actions: [], scriptstate_defaults: {} } },
  } as unknown as ActiveCard);
  const a = card('a'), b = card('b');
  const activeCards = new Map([['a', a], ['b', b]]);
  const sent: Extract<BackendToFrontend, { type: 'display_update' }>[] = [], logs: string[] = [];
  const notices: BackendToFrontend[] = [];
  const state = { legacy: false, toggle: '0', fail: false, builds: 0 };
  globals.spindle = { userStorage: { getJson: async () => ({ toggle_mode: state.toggle }) } };
  const delivery = createDisplayDelivery({
    activeCards, reactivate: async () => { activeCards.set('a', { ...a }); }, legacyMediaFindings: () => state.legacy, modulesByNamespaceFromCard: () => null,
    getCompiledLibraries: () => { state.builds++; return []; },
    send: message => { if (state.fail) throw Error('offline'); if (message.type === 'display_update') sent.push(message); else notices.push(message); },
    debugEnabled: () => true, debug: message => logs.push(message),
  });
  const push = (active = a, opts?: { force?: boolean; guiReload?: boolean }) =>
    delivery.push(active, active.chatId, 'owner', opts);
  return { a, b, activeCards, state, sent, logs, push, delivery, notices };
}

test('unchanged refreshes never build or serialize card data and explicit reloads still arrive', async () => {
  const { a, push, state, logs, sent, delivery } = fixture();
  await Promise.all([push(), push(), push()]);
  expect(sent).toHaveLength(1);
  expect(state.builds).toBe(0);
  const full = await delivery.full('a', 'character', 'owner');
  expect(full.cardVersion).toBe(sent[0]!.snapshot.cardVersion);
  expect(full.character.additionalAssets.privateName).toBeDefined();
  await push();
  await push(a, { force: true });
  await push(a, { guiReload: true });
  expect(sent).toHaveLength(3);
  expect(sent[2]!.reason).toBe('gui-reload');
  expect(JSON.stringify([sent, logs])).not.toContain('privateName');
  expect(logs.some(line => line.includes('configBytes=0'))).toBe(true);
  delivery.forget('owner');
  await push();
  expect(sent).toHaveLength(4);
});

test('an unchanged refresh gives tabs without a runtime a recovery signal', async () => {
  const { push, notices } = fixture();
  await push();
  await push();
  expect(notices).toEqual([{ type: 'display_snapshot_available', chatId: 'a', characterId: 'character' }]);
});

test('an explicit GUI reload survives replacement while preferences are being read', async () => {
  const { push, a, activeCards, sent } = fixture();
  await push();
  const pending = push(a, { guiReload: true });
  activeCards.delete('a');
  await pending;
  expect(sent).toHaveLength(2);
  expect(sent[1]!.reason).toBe('gui-reload');
  expect(sent[1]!.snapshot.cardVersion).not.toBe(sent[0]!.snapshot.cardVersion);
});

test('settings, dimensions, presets, cross-chat preferences and card replacements invalidate delivery', async () => {
  const { a, b, state, push, sent, activeCards, delivery } = fixture();
  await push();
  state.legacy = true;
  await push();
  setScreenDims('owner', { width: 750, height: 900 });
  await push();
  recordPresetToggleValues('a', 'owner', 'preset', { toggle_test: 3 });
  await push();
  state.toggle = '1';
  await push(b);
  state.toggle = '0';
  await push();
  expect(sent).toHaveLength(6);
  expect(sent[5]!.snapshot).toMatchObject({ legacyMediaFindings: true, screenWidth: 750, screenHeight: 900,
    togglePreferences: { toggle_mode: '0' }, presetToggles: { toggle_test: '3' } });
  const pending = push(a, { force: true });
  const edited = { ...a };
  activeCards.set('a', edited);
  await pending;
  expect(sent).toHaveLength(7);
  expect(sent[6]!.snapshot.cardVersion).not.toBe(sent[0]!.snapshot.cardVersion);
  expect((await delivery.full('a', 'character', 'owner')).cardVersion).toBe(sent[6]!.snapshot.cardVersion);
  await push(edited);
  expect(sent).toHaveLength(7);
  await expect(delivery.full('a', 'character', 'other')).rejects.toThrow();
  await expect(delivery.full('a', 'wrong', 'owner')).rejects.toThrow();
  activeCards.set('a', { ...a, ownerUserId: 'other' });
  await push(a, { force: true });
  activeCards.set('a', { ...a, card: { ...a.card, character_id: 'other' } });
  await push(a, { guiReload: true });
  expect(sent).toHaveLength(7);
});

test('failed delivery and targeted reads do not suppress retries for other tabs', async () => {
  const { state, push, sent, delivery } = fixture();
  state.fail = true;
  await expect(push()).rejects.toThrow('offline');
  state.fail = false;
  await delivery.full('a', 'character', 'owner');
  await push();
  expect(sent).toHaveLength(1);
});
