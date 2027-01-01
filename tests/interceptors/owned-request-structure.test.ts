import { describe, expect, test } from 'bun:test';
import type { LlmMessageDTO } from 'lumiverse-spindle-types';
import { withPromptSwitches, type OwnedPresetBlockMeta } from '../../src/core/preset/owned-metadata.js';
import { chatSlice, depthPart, loreAt, readLorePlace, readRequestParts, roleParts, WHOLE_HISTORY } from '../../src/core/preset/request-markers.js';
import { translateRisuPreset } from '../../src/core/preset/risup-translator.js';
import { removeThoughts } from '../../src/core/preset/thoughts.js';
import { applyRisuChatRanges, unescapeRequest } from '../../src/interceptors/risu-chat-ranges.js';
import { evaluateOwnedPresetBlock, type OwnedPresetBlockEvalInput } from '../../src/interpreter/preset/runtime-evaluator.js';

type Row = LlmMessageDTO & Record<string, unknown>;
const turn = (role: 'user' | 'assistant', content: string): Row => ({ role, content, __isChatHistory: true });
const block = (content: string): Row => ({ role: 'system', content, __opaqueMacroOutput: true });
const lore = (order: number, side: 'start' | 'end', depth: number, content: string): Row => ({
  role: 'system', content: loreAt({ order, fromEnd: side === 'end', depth }) + content,
  __opaqueMacroOutput: true, __isHistoryItem: true, __isWorldInfoEntry: true,
});
const owned = { mode: 'owned-verbatim' };
const run = (messages: Row[], meta: object = owned) => applyRisuChatRanges(messages, meta).map(m => `${m.role[0]}:${m.content as string}`);
const translate = (raw: Record<string, unknown>) => translateRisuPreset(raw as Parameters<typeof translateRisuPreset>[0], 'p.risup', { owned: true });

describe('request markers', () => {
  test('round trip and use only characters that stay invisible in a prompt viewer', () => {
    const text = roleParts([{ role: 'user', content: 'A' }, { role: 'assistant', content: 'B' }]) + chatSlice(2) + WHOLE_HISTORY + depthPart(3, 'D');
    expect(readRequestParts(text, 'system')).toEqual([
      { kind: 'text', role: 'user', content: 'A' }, { kind: 'text', role: 'assistant', content: 'B' },
      { kind: 'slice', index: 2 }, { kind: 'whole' }, { kind: 'depth', role: 'system', depth: 3, content: 'D' },
    ]);
    expect(text.replace(/[\u{E0001}\u{E0020}-\u{E007F}]/gu, '')).toBe('ABD');
    expect(readRequestParts('plain 🏴󠁧󠁢󠁥󠁮󠁧󠁿', 'system')).toBeUndefined();
    expect(readLorePlace(loreAt({ order: 4, fromEnd: true, depth: 0 }) + 'x')).toEqual({ place: { order: 4, fromEnd: true, depth: 0 }, content: 'x' });
  });
});

describe('sendChat history order', () => {
  test('places depth lore after emptied turns are gone', () => {
    const messages = [turn('assistant', 'Hi'), lore(0, 'start', 2, 'L'), turn('user', ''), turn('assistant', 'two'), turn('user', 'three')];
    expect(run(messages)).toEqual(['a:Hi', 'a:two', 's:L', 'u:three']);
  });

  test('inserts lore one after another, counting from either end', () => {
    const messages = [turn('assistant', 'Hi'), turn('user', 'one'), lore(2, 'end', 1, 'C'), lore(0, 'start', 1, 'A'), lore(1, 'start', 99, 'B')];
    expect(run(messages, { ...owned, promptSettings: { squashSystemMessages: false } })).toEqual(['a:Hi', 's:A', 'u:one', 's:C', 's:B']);
  });

  test('keeps a block between two chat items at its distance from the newest turn', () => {
    const meta = { ...owned, chatRanges: [{ start: null, end: -1 }, { start: -1, end: 0 }] };
    expect(run([turn('assistant', 'Hi'), turn('user', 'one'), block('MID'), turn('assistant', ' ')], meta)).toEqual(['a:Hi', 's:MID', 'u:one']);
  });

  test('never puts lore behind the newest turn of a preset without a template', () => {
    const messages = [turn('assistant', 'Hi'), turn('user', 'one'), lore(0, 'end', 0, 'L')];
    expect(run(messages, { ...owned, legacyPrompts: {} })).toEqual(['a:Hi', 's:L', 'u:one']);
  });

  test('repeats, moves and empties chat ranges', () => {
    const meta = { ...owned, chatRanges: [{ start: null, end: 0 }, { start: 1, end: -1 }, { start: -2, end: 0 }] };
    const messages = [turn('assistant', 'Hi'), turn('user', 'one'), turn('assistant', 'two'), block(chatSlice(1)), block('MID'), block(chatSlice(2))];
    expect(run(messages, meta)).toEqual(['a:Hi', 'u:one', 'a:two', 'u:one', 's:MID', 'u:one', 'a:two']);
  });

  test('inserts the depth prompt of a card from the end of the finished request', () => {
    expect(run([turn('user', 'one'), turn('assistant', 'two'), block('END' + depthPart(1, 'Note'))])).toEqual(['u:one', 'a:two', 's:Note', 's:END']);
  });

  test('strips thoughts and asset prompts from turns but not from the greeting', () => {
    const greeting = { ...turn('assistant', '<Thoughts>a</Thoughts>Hi'), __isHistoryGreeting: true };
    expect(run([greeting, turn('assistant', '<Thoughts>a<Thoughts>b</Thoughts></Thoughts>\n\nYes{{asset_prompt::x}}')]))
      .toEqual(['a:<Thoughts>a</Thoughts>Hi', 'a:Yes']);
  });
});

test('removeThoughts keeps an unclosed block and ends an unbalanced one at the first closing tag', () => {
  expect(removeThoughts('a<Thoughts>b')).toBe('a<Thoughts>b');
  expect(removeThoughts('a<Thoughts>b<Thoughts>c</Thoughts>d')).toBe('ad');
  expect(removeThoughts('a<Thoughts>b</Thoughts>\n\nc', true)).toBe('ac');
});

test('unescapeRequest restores the escaped syntax of the parser', () => {
  expect(unescapeRequest([{ role: 'user', content: '\uE9B8\uE9B9\uE9BA\uE9BB\uE9BC\uE9BD\uE9BE\uE9BF' }])[0]!.content).toBe('{}()&lt;&gt;:;');
});

describe('translated presets', () => {
  const chat = (...ranges: [number, number | 'end'][]) => [
    { type: 'plain', role: 'system', text: 'D' },
    ...ranges.map(([rangeStart, rangeEnd]) => ({ type: 'chat', rangeStart, rangeEnd })),
  ];
  const ranges = (raw: unknown[]) => (translate({ promptTemplate: raw }).preset.metadata!['lumirealm'] as { chatRanges?: unknown }).chatRanges;

  test('keep chat ranges that the host cannot express', () => {
    expect(ranges(chat([1, -1]))).toEqual([{ start: 1, end: -1 }]);
    expect(ranges(chat([0, 'end'], [-2, 'end']))).toEqual([{ start: null, end: 0 }, { start: -2, end: 0 }]);
    expect(() => translate({ promptTemplate: chat([0.5, 'end']) })).toThrow('not a pair of whole numbers');
  });

  test('offer the jailbreak and chain of thought switches only when the template reads them', () => {
    const names = (promptTemplate: unknown[]) => (translate({ promptTemplate }).preset.prompt_order ?? [])
      .flatMap(b => b.variables ?? []).map(v => [v.name, v.label]);
    expect(names([{ type: 'chat' }])).toEqual([]);
    expect(names([{ type: 'plain', text: '{{jbtoggled}}' }, { type: 'chat' }, { type: 'cot', text: 'x' }]))
      .toEqual([['jailbreakToggle', 'Toggle Jailbreak'], ['chainOfThought', 'Chain of Thoughts']]);
    expect(withPromptSwitches({ promptSettings: { jailbreakToggle: false } } as never, { jailbreakToggle: 1 }))
      .toEqual({ promptSettings: { jailbreakToggle: true } } as never);
  });

  test('fall back to the preprocessing texts of RisuAI only when the preset turns them on', () => {
    const settings = (raw: object) => (translate({ promptTemplate: [{ type: 'chat' }], ...raw }).preset.metadata!['lumirealm'] as { promptSettings?: object }).promptSettings;
    expect(settings({ promptPreprocess: true, additionalPrompt: '' })).toMatchObject({ descriptionPrefix: 'description of {{char}}: ', additionalPrompt: '' });
    expect(settings({ promptPreprocess: false })).not.toHaveProperty('descriptionPrefix');
  });
});

describe('preset blocks', () => {
  const render = (type: string, template: string, over: Partial<OwnedPresetBlockEvalInput> = {}, meta: Partial<OwnedPresetBlockMeta> = {}) =>
    evaluateOwnedPresetBlock({
      template, blockMeta: { itemIndex: 0, type, baselineSha256: '', ...meta }, presetMeta: {}, chatId: 'c', userName: 'User', charName: 'Mira',
      personaText: '', authorsNote: '', character: { description: 'Desc', personality: '', scenario: '' }, chat: { messages: [] },
      variables: {}, positionPt: {}, ...over,
    });

  test('leave asset and inlay macros as text', () => {
    expect(render('plain', '{{image::a}} {{inlay::b}} {{char}}')).toBe('{{image::a}} {{inlay::b}} Mira');
  });

  test('use the nickname of a card for {{char}}', () => {
    expect(render('plain', '{{char}} and <char>', { card: { nickname: 'Mi' } })).toBe('Mi and Mi');
  });

  test('give a utility bot its description and the whole history only', () => {
    const card = { utilityBot: true };
    expect(render('plain', 'Main', { card })).toBe('');
    expect(render('description', 'Wrap {{slot}}', { card })).toBe('Desc');
    expect(render('postEverything', '', { card })).toBe(WHOLE_HISTORY);
    expect(render('plain', 'Main', { card, presetMeta: { promptSettings: { utilOverride: true } } })).toBe('Main');
  });

  test('split the prompts of a preset without a template by role tags', () => {
    const presetMeta = { legacyPrompts: {} };
    expect(render('plain', 'Plain', { presetMeta }, { type2: 'main' })).toBe('Plain');
    expect(readRequestParts(render('plain', 'S\n@@user\nU', { presetMeta }, { type2: 'main' }), 'system')).toEqual([
      { kind: 'text', role: 'system', content: 'S' }, { kind: 'text', role: 'user', content: 'U' },
    ]);
  });
});
