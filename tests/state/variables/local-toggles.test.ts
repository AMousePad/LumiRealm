import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createDisplayWritebackHandlers } from '../../../src/handlers/display-writeback.js';
import { createVariablesTogglesService } from '../../../src/state/variables/variables-toggles.js';
import { VariableStateStore } from '../../../src/state/variables/variables-state.js';
import { ToggleStateStore } from '../../../src/state/variables/toggle-state.js';
import { LOCAL_TOGGLES_KEY, loadLocalToggles, localToggles, pinnedToggleValues, readLocalToggles, recordLocalToggles } from '../../../src/state/variables/local-toggles.js';
import { mergeEffectiveGlobals } from '../../../src/state/variables/toggle-preferences.js';
import { FrontendRuntimeState } from '../../../src/frontend-lua/state.js';
import type { ActiveCard } from '../../../src/interpreter/dispatch.js';
import type { BackendToFrontend } from '../../../src/types/messages.js';

const USER = 'user', CHAT = 'chat';
let metadata: Record<string, unknown>, stored: Record<string, string> | null, fail: boolean, failRead: boolean, writes: unknown[], sent: BackendToFrontend[];

beforeEach(() => {
  metadata = { other: 'kept' }; stored = { toggle_shared: '1' }; fail = false; failRead = false; writes = []; sent = [];
  recordLocalToggles(CHAT, USER, readLocalToggles(null));
  (globalThis as { spindle?: unknown }).spindle = {
    chats: { get: async () => { if (failRead) throw new Error('unreachable'); const seen = { metadata }; await Bun.sleep(1); return seen; } },
    runtimeState: { write: async (_chat: string, command: { key: string; value: unknown }) => {
      await Bun.sleep(1);
      if (fail) throw new Error('offline');
      writes.push(command.value); metadata = { ...metadata, [command.key]: command.value };
    } },
    userStorage: { getJson: async () => stored, setJson: async (_path: string, value: Record<string, string>) => { stored = value; } },
  };
});
afterEach(() => { recordLocalToggles(CHAT, USER, readLocalToggles(null)); delete (globalThis as { spindle?: unknown }).spindle; });

function service() {
  const active = { chatId: CHAT, ownerUserId: USER, lumirealm: { user_overrides: {} }, card: { character_id: 'c', risuPayload: { scriptstate_defaults: {} } } } as unknown as ActiveCard;
  return createVariablesTogglesService({
    translateLang: 'en', variableState: new VariableStateStore(), toggleState: new ToggleStateStore(),
    readLumirealm: async () => null, readAttachedModuleEnvelopes: async () => [], ensureActiveCardForChat: async () => active,
    refreshBgHtml: async () => {}, send: (message: BackendToFrontend) => { sent.push(message); }, log: { info() {}, warn() {}, debug() {} }, errMsg: (error: unknown) => (error as Error).message,
  } as unknown as Parameters<typeof createVariablesTogglesService>[0]);
}
const last = () => sent.filter(message => message.type === 'set_variables').at(-1) as Extract<BackendToFrontend, { type: 'set_variables' }>;

test('changes stay with the chat while local toggles are on, and survive turning them off', async () => {
  const toggles = service();
  expect((await toggles.setLocalTogglesEnabled(CHAT, true, USER)).ok).toBe(true);
  await Promise.all([toggles.writeToggleValue(CHAT, 'shared', '0', USER), toggles.writeToggleValue(CHAT, 'mode', '2', USER)]);
  expect(stored).toEqual({ toggle_shared: '1' });
  expect(metadata).toEqual({ other: 'kept', [LOCAL_TOGGLES_KEY]: { enabled: true, values: { toggle_shared: '0', toggle_mode: '2' } } });
  expect(last().scopes.global).toMatchObject({ toggle_shared: '0', toggle_mode: '2' });
  expect(last().localToggles).toEqual({ enabled: true, pinned: ['toggle_shared', 'toggle_mode'] });
  await toggles.setLocalTogglesEnabled(CHAT, false, USER);
  expect(last().scopes.global.toggle_shared).toBe('0');
  expect(readLocalToggles(metadata)).toEqual(localToggles(CHAT, USER));
});

test('removing a pin or changing it with local toggles off returns to the shared value', async () => {
  const toggles = service();
  metadata[LOCAL_TOGGLES_KEY] = { enabled: false, values: { toggle_shared: '0', toggle_mode: '2' } };
  await toggles.removeLocalToggle(CHAT, 'mode', USER);
  expect(localToggles(CHAT, USER).values).toEqual({ toggle_shared: '0' });
  await toggles.writeToggleValue(CHAT, 'shared', '5', USER);
  expect(localToggles(CHAT, USER).values).toEqual({});
  expect(stored).toEqual({ toggle_shared: '5' });
  expect(last().scopes.global.toggle_shared).toBe('5');
});

test('a failed write is reported and keeps the previous value', async () => {
  const toggles = service();
  await toggles.setLocalTogglesEnabled(CHAT, true, USER);
  fail = true;
  expect(await toggles.writeToggleValue(CHAT, 'shared', '0', USER)).toEqual({ ok: false, reason: 'offline' });
  expect(pinnedToggleValues(CHAT, USER)).toEqual({});
});

test('pins are scoped to one chat and owner, and an empty pin does not override', () => {
  recordLocalToggles(CHAT, USER, { enabled: true, values: { toggle_a: '1', toggle_b: '', toggle_c: 'null' } });
  expect(pinnedToggleValues(CHAT, USER)).toEqual({ toggle_a: '1' });
  expect(pinnedToggleValues(CHAT, 'other')).toEqual({});
  expect(pinnedToggleValues('elsewhere', USER)).toEqual({});
  expect(readLocalToggles({ [LOCAL_TOGGLES_KEY]: { enabled: 'yes', values: { toggle_a: 1, plain: 'x', toggle_b: 'y' } } })).toEqual({ enabled: false, values: { toggle_b: 'y' } });
  expect(readLocalToggles({ [LOCAL_TOGGLES_KEY]: [] })).toEqual({ enabled: false, values: {} });
});

test('pins win over every other toggle source in both readers', () => {
  for (const preferences of [null, { toggle_a: 'saved' }]) {
    expect(mergeEffectiveGlobals({ toggle_a: 'chat' }, preferences, { toggle_a: 'preset' }, { toggle_a: 'pin' })).toEqual({ toggle_a: 'pin' });
    const state = new FrontendRuntimeState({ revision: { epoch: 'e', sequence: 1 }, chat: { id: CHAT, metadata: { macro_variables: { global: { toggle_a: 'chat' } } } }, character: { id: 'c' }, persona: null, messages: [], lore: [],
      globalVariables: { toggle_a: 'chat' } }, async () => { throw new Error('unused'); }, () => {});
    state.setToggles(preferences, { toggle_a: 'preset' }, { toggle_a: 'pin' });
    expect([state.variable('toggle_a', true), state.globalVariables().toggle_a]).toEqual(['pin', 'pin']);
    state.setToggles(preferences, { toggle_a: 'preset' });
    expect(state.variable('toggle_a', true)).toBe(preferences ? 'saved' : 'chat');
  }
});

test('a change builds on the saved pins when the earlier read failed', async () => {
  const toggles = service();
  metadata[LOCAL_TOGGLES_KEY] = { enabled: true, values: { toggle_a: '1', toggle_b: '2' } };
  failRead = true;
  await expect(loadLocalToggles(CHAT, USER)).rejects.toThrow('unreachable');
  expect((await toggles.setLocalTogglesEnabled(CHAT, false, USER)).ok).toBe(false);
  expect(writes).toEqual([]);
  failRead = false;
  expect((await toggles.writeToggleValue(CHAT, 'a', '5', USER)).ok).toBe(true);
  expect(readLocalToggles(metadata)).toEqual({ enabled: true, values: { toggle_a: '5', toggle_b: '2' } });
  expect(stored).toEqual({ toggle_shared: '1' });
});

test('a load that began before a save does not bring back the old pins', async () => {
  const toggles = service();
  metadata[LOCAL_TOGGLES_KEY] = { enabled: true, values: { toggle_a: '1' } };
  await loadLocalToggles(CHAT, USER);
  const get = (globalThis as any).spindle.chats.get;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  (globalThis as any).spindle.chats.get = async () => { const seen = { metadata }; await held; return seen; };
  const slow = loadLocalToggles(CHAT, USER);
  (globalThis as any).spindle.chats.get = get;
  await toggles.writeToggleValue(CHAT, 'a', '9', USER);
  release(); await slow;
  expect(pinnedToggleValues(CHAT, USER)).toEqual({ toggle_a: '9' });
  await toggles.writeToggleValue(CHAT, 'b', '3', USER);
  expect(readLocalToggles(metadata).values).toEqual({ toggle_a: '9', toggle_b: '3' });
});

test('a pin set while another write replaces the chat metadata is kept', async () => {
  const toggles = service();
  metadata[LOCAL_TOGGLES_KEY] = { enabled: true, values: { toggle_a: '0' } };
  (globalThis as any).spindle.chats.update = async (_chat: string, patch: { metadata: Record<string, unknown> }) => { await Bun.sleep(3); metadata = patch.metadata; };
  const ctx = { userId: USER, log: { info() {}, warn() {} }, errMsg: String } as never;
  await Promise.all([
    createDisplayWritebackHandlers().display_writeback({ type: 'display_writeback', chatId: CHAT, vars: { x: '1' } } as never, ctx),
    toggles.writeToggleValue(CHAT, 'a', '7', USER),
    toggles.writeLocalVariable(CHAT, 'y', '2', USER),
  ]);
  expect(readLocalToggles(metadata).values).toEqual({ toggle_a: '7' });
  expect(metadata['chat_variables']).toEqual({ x: '1', y: '2' });
});

test('a shared change is saved before the pin it replaces goes away', async () => {
  const toggles = service();
  metadata[LOCAL_TOGGLES_KEY] = { enabled: false, values: { toggle_shared: '0' } };
  const { setJson } = (globalThis as any).spindle.userStorage;
  (globalThis as any).spindle.userStorage.setJson = async () => { throw new Error('disk full'); };
  expect(await toggles.writeToggleValue(CHAT, 'shared', '7', USER)).toMatchObject({ ok: false, reason: 'disk full' });
  expect(readLocalToggles(metadata).values).toEqual({ toggle_shared: '0' });
  (globalThis as any).spindle.userStorage.setJson = setJson;
  sent.length = 0;
  await toggles.writeToggleValue(CHAT, 'shared', '7', USER);
  expect(sent.flatMap(message => message.type === 'set_variables' ? [message.scopes.global.toggle_shared] : [])).toEqual(['7']);
});

test('a change sent before local toggles are turned on stays shared', async () => {
  const toggles = service();
  await Promise.all([toggles.writeToggleValue(CHAT, 'shared', '7', USER), toggles.setLocalTogglesEnabled(CHAT, true, USER)]);
  expect(stored).toEqual({ toggle_shared: '7' });
  expect(readLocalToggles(metadata)).toEqual({ enabled: true, values: {} });
});

test('an unreadable chat rejects a refresh the user asked for, and only that one', async () => {
  const toggles = service();
  failRead = true;
  const active = { lumirealm: { user_overrides: {} }, card: { character_id: 'c', risuPayload: {} } } as unknown as ActiveCard;
  await toggles.refreshVariables(active, CHAT, USER, { force: true });
  await expect(toggles.refreshVariables(active, CHAT, USER, { force: true, required: true })).rejects.toThrow('unreachable');
});
