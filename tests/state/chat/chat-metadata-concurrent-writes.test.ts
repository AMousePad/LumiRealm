import { afterAll, beforeEach, expect, test } from 'bun:test';
import { makeSeedAuthorsNoteFromDepthPrompt } from '../../../src/boot/misc.js';
import { ToggleStateStore } from '../../../src/state/variables/toggle-state.js';
import { VariableStateStore } from '../../../src/state/variables/variables-state.js';
import { createVariablesTogglesService, type VariablesTogglesDeps } from '../../../src/state/variables/variables-toggles.js';

const previous = (globalThis as { spindle?: unknown }).spindle;
afterAll(() => { (globalThis as { spindle?: unknown }).spindle = previous; });

const log = { info: () => {}, warn: () => {}, debug: () => {} };
const active = { card: { character_id: 'ch1', risuPayload: {} }, lumirealm: { user_overrides: {} } };
const service = createVariablesTogglesService({
  translateLang: 'en', variableState: new VariableStateStore(), toggleState: new ToggleStateStore(),
  ensureActiveCardForChat: async () => active, refreshBgHtml: async () => {}, send: () => {}, log, errMsg: String,
} as unknown as VariablesTogglesDeps);

let metadata: Record<string, unknown>;
beforeEach(() => {
  metadata = {};
  // The host replaces the whole metadata object, and each call is one request/reply round trip.
  (globalThis as { spindle?: unknown }).spindle = {
    chats: {
      get: async () => { await Bun.sleep(0); return { metadata: structuredClone(metadata) }; },
      update: async (_id: string, input: { metadata: Record<string, unknown> }) => { await Bun.sleep(0); metadata = structuredClone(input.metadata); },
    },
    userStorage: { getJson: async () => ({}), setJson: async () => {} },
  };
});

test('two variables set at the same time are both stored', async () => {
  await Promise.all([service.writeLocalVariable('c1', 'a', '1', 'u1'), service.writeLocalVariable('c1', 'b', '2', 'u1')]);
  expect(metadata).toEqual({ chat_variables: { a: '1', b: '2' } });
});

test('seeding the author note keeps a variable written meanwhile', async () => {
  const seed = makeSeedAuthorsNoteFromDepthPrompt({ log, errMsg: String });
  await Promise.all([
    service.writeLocalVariable('c1', 'a', '1', 'u1'),
    seed('c1', 'u1', { depth_prompt: { prompt: 'note', depth: 4, role: 'system' } }),
  ]);
  expect(metadata).toMatchObject({ chat_variables: { a: '1' }, authors_note: { content: 'note' } });
});
