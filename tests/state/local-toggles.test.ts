import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createVariablesTogglesService } from '../../src/state/variables-toggles.js';
import { VariableStateStore } from '../../src/state/variables-state.js';
import { ToggleStateStore } from '../../src/state/toggle-state.js';
import { LOCAL_TOGGLES_KEY, localToggles, pinnedToggleValues, readLocalToggles, recordLocalToggles } from '../../src/state/local-toggles.js';
import { mergeEffectiveGlobals } from '../../src/state/toggle-preferences.js';
import { FrontendRuntimeState } from '../../src/frontend-lua/state.js';
import type { ActiveCard } from '../../src/interpreter/dispatch.js';
import type { BackendToFrontend } from '../../src/types/messages.js';

const USER = 'user', CHAT = 'chat';
let metadata: Record<string, unknown>, stored: Record<string, string> | null, fail: boolean, writes: unknown[], sent: BackendToFrontend[];

beforeEach(() => {
  metadata = { other: 'kept' }; stored = { toggle_shared: '1' }; fail = false; writes = []; sent = [];
  recordLocalToggles(CHAT, USER, readLocalToggles(null));
  (globalThis as { spindle?: unknown }).spindle = {
    chats: { get: async () => ({ metadata }) },
    runtimeState: { write: async (_chat: string, command: { key: string; value: unknown }) => {
      await Bun.sleep(1);
      if (fail) throw new Error('offline');
      writes.push(command.value); metadata = { ...metadata, [command.key]: command.value };
    } },
    userStorage: { getJson: async () => stored, setJson: async (_path: string, value: Record<string, string>) => { stored = value; } },
  };
});
afterEach(() => { delete (globalThis as { spindle?: unknown }).spindle; });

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
  recordLocalToggles(CHAT, USER, { enabled: false, values: { toggle_shared: '0', toggle_mode: '2' } });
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
  expect(await toggles.writeToggleValue(CHAT, 'shared', '0', USER)).toEqual({ ok: false, reason: 'local toggles write failed: offline' });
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
