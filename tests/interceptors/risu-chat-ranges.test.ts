import { afterEach, expect, test } from 'bun:test';
import type { InterceptorContextDTO, InterceptorHandler, LlmMessageDTO } from 'lumiverse-spindle-types';
import { translateRisuPreset } from '../../src/core/preset/risup-translator.js';
import type { ActiveCard } from '../../src/interpreter/dispatch.js';
import { createLumiInterceptors, type CreateLumiInterceptorsDeps } from '../../src/interceptors/lumi-hooks.js';
import { applyRisuChatRanges } from '../../src/interceptors/risu-chat-ranges.js';

test('systemizeChat joins formatted turns with compatible blocks but keeps the separator and opt-out slice', () => {
  const meta = translateRisuPreset({
    promptSettings: { sendChatAsSystem: true },
    promptTemplate: [
      { type: 'chat', rangeStart: 0, rangeEnd: -1 },
      { type: 'plain', text: 'Between' },
      { type: 'chat', rangeStart: -1, rangeEnd: 'end', chatAsOriginalOnSystem: true },
    ],
  }, 'history.risup', { owned: true }).preset.metadata!['lumirealm'];
  const messages = [
    { role: 'system', content: 'Setup' },
    { role: 'system', content: 'Start', __isHistoryPrefix: true },
    { role: 'user', content: 'Question', __isChatHistory: true, name: 'User' },
    { role: 'assistant', content: 'Answer', __isChatHistory: true },
    { role: 'system', content: 'Between' },
    { role: 'user', content: 'Again', __isChatHistory: true },
  ] as LlmMessageDTO[];
  const original = structuredClone(messages);
  const out = applyRisuChatRanges(messages, meta);
  expect(out.map(m => [m.role, m.content])).toEqual([
    ['system', 'Setup'], ['system', 'Start'], ['system', 'user: Question\n\nassistant: Answer\n\nBetween'], ['user', 'Again'],
  ]);
  expect(out[2]?.name).toBeUndefined();
  expect(messages).toEqual(original);
});

test('sendChatAsSystem covers a whole template, examples, named turns, media and model-specific grouping', () => {
  const messages = [
    { role: 'system', content: 'Prompt' },
    { role: 'assistant', content: 'Answer', name: 'example_bot', __isChatHistory: true },
    { role: 'user', content: 'User: turn', attr: ['nameAdded'], __isChatHistory: true },
    { role: 'assistant', content: [{ type: 'text', text: 'Image' }, { type: 'image', data: 'x', mime_type: 'image/png' }], __isChatHistory: true },
  ] as LlmMessageDTO[];
  const settings = { promptSettings: { sendChatAsSystem: true } };
  const owned = (aiModel: string, original: boolean) => translateRisuPreset({
    ...settings, aiModel, promptTemplate: [{ type: 'chat', chatAsOriginalOnSystem: original }],
  }, 'history.risup', { owned: true }).preset.metadata!['lumirealm'];
  const out = applyRisuChatRanges(messages, owned('gpt4o', false));
  expect(out[0]).toMatchObject({ role: 'system', content: 'Prompt\n\nexample_bot: Answer\n\nUser: turn' });
  expect(out[1]).toMatchObject({ role: 'system', content: [
    { type: 'text', text: 'assistant: Image' }, { type: 'image', data: 'x', mime_type: 'image/png' },
  ] });
  expect(applyRisuChatRanges(messages, owned('novelai', false)).map(m => m.role)).toEqual(['system', 'system', 'system', 'system']);
  expect(applyRisuChatRanges(messages, owned('gpt4o', true))).toEqual(messages);
  expect(applyRisuChatRanges(messages, { ...settings, mode: 'legacy-translated' })).toEqual(messages);
  const legacy = translateRisuPreset({ ...settings, mainPrompt: 'Hello' }, 'old.risup', { owned: true });
  expect(applyRisuChatRanges(messages, legacy.preset.metadata!['lumirealm'])).toEqual(messages);
});

test('preformatted system turns retain their individual memos when systemizing a named greeting', () => {
  const meta = { mode: 'owned-verbatim', promptSettings: { sendChatAsSystem: true } };
  const rows = [
    { role: 'assistant', content: 'Guide: Hello', __isChatHistory: true, __historyNameAdded: true },
    { role: 'system', content: '[Guide] One', __isChatHistory: true, sourceMessageId: 'a' },
    { role: 'system', content: '[Guide] Two', __isChatHistory: true, sourceMessageId: 'b' },
  ] as LlmMessageDTO[];
  expect(applyRisuChatRanges(rows, meta).map(m => m.content)).toEqual(['Guide: Hello', '[Guide] One', '[Guide] Two']);
});

test('sendChat trims only final owned messages after pushPrompts preserves interior spaces', () => {
  const owned = { mode: 'owned-verbatim' };
  const text = { role: 'system' as const, __opaqueMacroOutput: true };
  const ordinary = { ...text, content: ' Extra ' };
  const native = { role: 'system' as const, content: ' Native ' };
  const media = { ...text, content: [{ type: 'text' as const, text: ' Part ' }] };
  const messages = [ordinary, native, media];
  expect(applyRisuChatRanges(messages, owned)).toEqual([{ ...ordinary, content: 'Extra' }, native, media]);
  expect(applyRisuChatRanges(messages, { mode: 'legacy-translated' })).toEqual(messages);
  const depth = { ...text, __isWorldInfoEntry: true, __isHistoryItem: true };
  expect(applyRisuChatRanges([
    { ...depth, content: '  First  ' }, { ...depth, content: '  Second  ' },
  ], owned).map(m => m.content)).toEqual(['First  \n\n  Second']);
  expect(ordinary.content).toBe(' Extra ');
});

test('sendChat counts empty depth positions before slicing and pushPrompts skips them after systemizeChat', () => {
  const depth = { role: 'system' as const, content: ' ', __isHistoryItem: true, __isWorldInfoEntry: true, __opaqueMacroOutput: true };
  const last = { role: 'user' as const, content: 'Last', __isChatHistory: true };
  const all = { mode: 'owned-verbatim' };
  const tail = { ...all, chatRanges: [{ start: -1, end: 0 }] };
  const messages = [last, depth];
  expect(applyRisuChatRanges(messages, { ...all, chatRanges: [{ start: null, end: -1 }] })).toEqual([last]);
  expect(applyRisuChatRanges(messages, tail)).toEqual([]);
  expect(applyRisuChatRanges(messages, all)).toEqual([last]);
  expect(applyRisuChatRanges(messages, { ...all, promptSettings: { squashSystemMessages: false } })).toEqual([last]);
  const system = { ...tail, promptSettings: { sendChatAsSystem: true } };
  expect(applyRisuChatRanges([last, { ...depth, role: 'user' }], system).map(m => m.content)).toEqual(['user:']);
  expect(applyRisuChatRanges([last, depth, last], { ...all, promptSettings: system.promptSettings }).map(m => m.content))
    .toEqual(['user: Last\n\nuser: Last']);
  expect(applyRisuChatRanges(messages, { mode: 'legacy-translated' })).toEqual(messages);
});

test('pushPrompts groups owned anchors after empty slices and respects separate messages', () => {
  const meta = (aiModel: string) => translateRisuPreset({
    aiModel, promptTemplate: [
      { type: 'plain', role: 'system', text: 'D' },
      { type: 'chat', rangeStart: 0, rangeEnd: -2 },
      { type: 'plain', role: 'system', text: 'Anchor' },
      { type: 'chat', rangeStart: -2, rangeEnd: 'end' },
    ],
  }, 'anchor.risup', { owned: true }).preset.metadata!['lumirealm'] as Record<string, unknown>;
  const head = { role: 'system' as const, content: 'D', __opaqueMacroOutput: true };
  const anchor = { ...head, content: 'Anchor' };
  const start = { ...head, content: 'Start', __isHistoryPrefix: true };
  const next = { role: 'user' as const, content: 'Question', __isChatHistory: true };
  const rows = [head, anchor, start, next];
  const owned = meta('gpt4o');
  expect(owned).not.toHaveProperty('chatRanges');
  expect(applyRisuChatRanges(rows, owned).map(m => m.content)).toEqual(['D\n\nAnchor', 'Start', 'Question']);
  const clipped = { ...owned, chatRanges: [{ start: -1, end: 0 }] };
  expect(applyRisuChatRanges([head, start, anchor, next], clipped).map(m => m.content)).toEqual(['D\n\nAnchor', 'Question']);
  for (const boundary of [{ name: 'named' }, { memo: 'memo' }, { __opaqueMacroOutput: false }, { __isChatHistory: true }]) {
    expect(applyRisuChatRanges([head, { ...anchor, ...boundary }], owned)).toHaveLength(2);
  }
  const native = { role: 'system' as const, content: 'Native' };
  const asSystem = { ...owned, promptSettings: { sendChatAsSystem: true } };
  for (const turn of [next, { ...next, __opaqueMacroOutput: true }]) {
    expect(applyRisuChatRanges([head, native, turn, anchor], asSystem).map(m => m.content))
      .toEqual(['D', 'Native', 'user: Question\n\nAnchor']);
    expect(applyRisuChatRanges([head, turn, anchor], asSystem).map(m => m.content))
      .toEqual(['D\n\nuser: Question\n\nAnchor']);
  }
  expect(applyRisuChatRanges(rows, meta('novelai'))).toEqual(rows);
  expect(applyRisuChatRanges(rows, { mode: 'legacy-translated' })).toEqual(rows);
  expect(head.content).toBe('D');
});

test('pushPrompts joins adjacent owned system lore only after the range counts each row', () => {
  const preset = (aiModel: string) => translateRisuPreset({
    aiModel, promptTemplate: [{ type: 'chat' }],
  }, 'depth.risup', { owned: true }).preset.metadata!['lumirealm'];
  const depth = { role: 'system' as const, __isHistoryItem: true, __isWorldInfoEntry: true, __opaqueMacroOutput: true };
  const messages = [
    { role: 'system' as const, content: 'Prefix', __isHistoryPrefix: true, __opaqueMacroOutput: true },
    { ...depth, content: 'A' }, { ...depth, content: 'B' },
    { role: 'system' as const, content: 'Tail', __opaqueMacroOutput: true },
    { role: 'system' as const, content: 'Native' },
  ];
  const original = structuredClone(messages);
  const meta = preset('gpt4o') as Record<string, unknown>;
  expect(applyRisuChatRanges(messages, meta).map(m => m.content)).toEqual(['Prefix', 'A\n\nB\n\nTail', 'Native']);
  expect(applyRisuChatRanges(messages, { ...meta, chatRanges: [{ start: -1, end: 0 }] }).map(m => m.content))
    .toEqual(['B\n\nTail', 'Native']);
  expect(applyRisuChatRanges(messages, preset('novelai'))).toEqual(messages);
  expect(applyRisuChatRanges(messages, { mode: 'legacy-translated' })).toEqual(messages);
  expect(messages).toEqual(original);
});

test('depth lore grouping respects model settings even without systemized chat', () => {
  const { preset } = translateRisuPreset({
    aiModel: 'novelai', promptTemplate: [{ type: 'chat' }],
  }, 'depth.risup', { owned: true });
  expect(preset.metadata!['lumirealm']).toMatchObject({ promptSettings: { squashSystemMessages: false } });
});

test('Risu slices include depth lore but exclude unrelated host injections', () => {
  const rows = [
    { role: 'user', content: 'Last turn', __isChatHistory: true },
    { role: 'system', content: 'Host injection' },
    { role: 'system', content: 'Depth', __isHistoryItem: true },
  ] as LlmMessageDTO[];
  const owned = { mode: 'owned-verbatim', chatRanges: [{ start: -1, end: 0 }] };
  expect(applyRisuChatRanges(rows, owned)).toEqual(rows.slice(1));
});

type RisuChat = { rangeStart: number; rangeEnd: number | 'end' };

// Port of Risu's sendChat 'chat' case over the host history, which has no example or separator prefix.
function risuSlice({ rangeStart, rangeEnd }: RisuChat, length: number): number[] {
  let start = rangeStart;
  let end = rangeEnd === 'end' ? length : rangeEnd;
  if (start === -1000) {
    start = 0;
    end = length;
  }
  if (start < 0) start = Math.max(0, length + start);
  if (end < 0) end = Math.max(0, length + end);
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
}

const presetMetadata = (chats: RisuChat[]): unknown => {
  const { metadata } = translateRisuPreset({ promptTemplate: chats.map((chat) => ({ type: 'chat', ...chat })) }).preset;
  return (metadata as { lumirealm?: unknown }).lumirealm;
};

const history = (length: number): LlmMessageDTO[] => [
  { role: 'system', content: 'main' },
  ...Array.from({ length }, (_, i): LlmMessageDTO[] => [
    { role: 'user', content: `m${i}`, __isChatHistory: true },
    { role: 'system', content: `note${i}` },
  ]).flat(),
];

for (const chats of [
  [{ rangeStart: 0, rangeEnd: -6 }, { rangeStart: -6, rangeEnd: -4 }, { rangeStart: -4, rangeEnd: 'end' }],
  [{ rangeStart: -1000, rangeEnd: 'end' }],
  [{ rangeStart: -10, rangeEnd: 'end' }],
  [{ rangeStart: 0, rangeEnd: -2 }],
  [{ rangeStart: 0, rangeEnd: -6 }, { rangeStart: -4, rangeEnd: 'end' }],
  [{ rangeStart: -8, rangeEnd: -5 }, { rangeStart: -3, rangeEnd: -1 }],
  [],
] satisfies RisuChat[][]) {
  test(`keeps the chat-history turns Risu's chat slices send: ${JSON.stringify(chats)}`, () => {
    for (let length = 0; length <= 12; length++) {
      const messages = history(length);
      const sent = new Set(chats.flatMap((chat) => risuSlice(chat, length)));
      const kept = applyRisuChatRanges(messages, presetMetadata(chats));
      expect(kept).toEqual(messages.filter((m) => !m.__isChatHistory || sent.has(Number(String(m.content).slice(1)))));
    }
  });
}

test('owned imports slice the separator and selected messages using absolute or relative indices', () => {
  for (const [start, end] of [[1, 'end'], [1, 3], [0, 2], [2, -1], [-2, 'end'], [5, 'end']] as const) {
    const preset = translateRisuPreset({
      promptTemplate: [{ type: 'chat', rangeStart: start, rangeEnd: end }],
      promptSettings: { trimStartNewChat: false },
    }, 'slices.risup', { owned: true }).preset;
    const messages = history(4);
    const selected = applyRisuChatRanges(messages, preset.metadata!['lumirealm']).filter(m => m.__isChatHistory);
    expect(selected.map(m => m.content)).toEqual(
      messages.filter(m => m.__isChatHistory).slice(start, end === 'end' ? undefined : end).map(m => m.content),
    );
  }
});

test('sendChat counts the standalone prefix without treating it as a persisted turn', () => {
  const opening = { role: 'system' as const, content: 'Start', __isHistoryPrefix: true };
  const messages = [opening, ...history(2)];
  const preset = { mode: 'owned-verbatim', chatRanges: [{ start: 1, end: 0 }] };
  expect(applyRisuChatRanges(messages, preset)).toEqual(history(2));
  expect(applyRisuChatRanges(messages, { ...preset, chatRanges: [{ start: null, end: 1 }] }))
    .toEqual(messages.filter(m => !('__isChatHistory' in m && m.__isChatHistory)));
});

test('owned history behavior follows sendChat without changing legacy host defaults', () => {
  const raw = { promptTemplate: [{ type: 'chat' }] };
  const settings = (aiModel: string, trimStartNewChat: boolean) =>
    translateRisuPreset({ ...raw, aiModel, promptSettings: { trimStartNewChat } }, 'history.risup', { owned: true }).preset.prompts;
  expect(settings('gpt4o', false)).toMatchObject({
    promptBehavior: { newChatPrompt: '[Start a new chat]', includeNewChatPromptInHistory: true, ownerMessageFrame: true, emptySendNudge: '' },
    completionSettings: { squashSystemMessages: true },
  });
  expect(settings('claude', true)).toMatchObject({ promptBehavior: { newChatPrompt: '' } });
  expect(settings('novelai', false)).toMatchObject({
    promptBehavior: { newChatPrompt: '' }, completionSettings: { squashSystemMessages: false },
  });
  expect(translateRisuPreset(raw).preset.prompts).toBeUndefined();
});

test('records no ranges for chat slices that cover the whole history', () => {
  expect(presetMetadata([{ rangeStart: 0, rangeEnd: -2 }, { rangeStart: -2, rangeEnd: 'end' }])).toBeUndefined();
  expect(translateRisuPreset({}).preset.metadata).not.toHaveProperty('lumirealm');
});

test('leaves the prompt untouched without ranges and rejects malformed ones', () => {
  const messages = history(3);
  expect(applyRisuChatRanges(messages, undefined)).toBe(messages);
  expect(applyRisuChatRanges(messages, null)).toBe(messages);
  expect(applyRisuChatRanges(messages, {})).toBe(messages);
  for (const chatRanges of [{}, [{ start: 2, end: 0 }], [{ start: null, end: 3 }], [{ start: null }]]) {
    expect(() => applyRisuChatRanges(messages, { chatRanges })).toThrow(TypeError);
  }
});

afterEach(() => {
  delete (globalThis as { spindle?: unknown }).spindle;
});

test('trims chat history in the prompt interceptor for card and non-card chats', async () => {
  let interceptor: InterceptorHandler | null = null;
  (globalThis as { spindle?: unknown }).spindle = {
    registerMacroInterceptor() {},
    registerMessageContentProcessor() {},
    registerInterceptor(handler: InterceptorHandler) { interceptor = handler; },
    registerWorldInfoInterceptor() {},
    registerContextHandler() {},
    generate: { raw: async () => ({ content: '' }) },
    userStorage: { getJson: async () => null },
    regex_scripts: { getActive: async () => [{ id: 'regex', find_regex: 'm', replace_string: 'M', flags: 'g', substitute_macros: 'none', placement: ['user_input'], target: 'prompt', disabled: false }] },
    chats: { get: async () => ({ metadata: {} }) },
    characters: { get: async () => ({ name: 'Character' }) },
    chat: { getMessages: async () => [] },
    personas: { getActive: async () => null },
  };
  const card = {
    ownerUserId: 'user',
    card: { character_id: 'character', risuPayload: { triggers: [{ effect: [] }], lua_scripts: [], extra: {} } },
  } as unknown as ActiveCard;
  const regexInput: string[][] = [];
  const luaInput: string[][] = [];
  const contents = (messages: readonly LlmMessageDTO[]) => messages.map((m) => String(m.content));
  createLumiInterceptors({
    activeCardByChat: new Map([['card-chat', card]]),
    ensureActiveCardForChat: async () => null,
    isPromptRegexAuthoritative: (chatId: string) => chatId === 'card-chat',
    runMessageVarPass: async () => {},
    getCachedSettingsSync: () => ({ legacyMediaFindings: false }),
    modulesByNamespaceFromCard: () => null,
    dispatchPromptRegex: async (_prebuilt: unknown, _scripts: unknown, messages: LlmMessageDTO[]) => {
      regexInput.push(contents(messages));
      return { ok: true, changed: true, messages: messages.map((m) => ({ ...m, content: String(m.content).toUpperCase() })) };
    },
    executeFrontend: async (_chatId: string, _characterId: string, operation: { messages: LlmMessageDTO[] }) => {
      luaInput.push(contents(operation.messages));
      return operation.messages;
    },
    log: { info() {}, warn() {}, error() {}, trace() {}, debug() {} },
    errMsg: String,
  } as unknown as CreateLumiInterceptorsDeps).registerAll();
  const context = (chatId: string) => ({
    userId: 'user',
    chatId,
    generationType: 'normal',
    characterId: 'character',
    personaId: null,
    presetMetadata: presetMetadata([{ rangeStart: -2, rangeEnd: 'end' }]),
  }) as InterceptorContextDTO;

  expect(contents(await interceptor!(history(4), context('plain-chat')) as LlmMessageDTO[]))
    .toEqual(['main', 'note0', 'note1', 'm2', 'note2', 'm3', 'note3']);

  const sent = await interceptor!(history(4), context('card-chat')) as LlmMessageDTO[];
  // Risu runs prompt regex over the whole chat list and editRequest triggers on the sliced request.
  expect(regexInput).toEqual([contents(history(4))]);
  expect(luaInput).toEqual([['MAIN', 'NOTE0', 'NOTE1', 'M2', 'NOTE2', 'M3', 'NOTE3']]);
  expect(contents(sent)).toEqual(luaInput[0]!);
});
