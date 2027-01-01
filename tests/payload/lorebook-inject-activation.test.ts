import { describe, expect, test } from 'bun:test';
import { runWorldInfoInterceptor } from '../../src/payload/lorebook-decorator-runtime.js';
import type { WorldInfoEntryView } from '../../src/payload/world-info-entry.js';
import { createLoreMatcher } from '../../src/payload/lorebook-key-match.js';

const entry = (id: string, fields: Partial<WorldInfoEntryView> = {}): WorldInfoEntryView => ({
  id, disabled: false, comment: id, key: [], keysecondary: [], content: id, priority: 0, extensions: {}, ...fields,
});
const run = (entries: WorldInfoEntryView[], text = 'The dragon sleeps', maxRecursionPasses = 0) => runWorldInfoInterceptor({
  entries, messages: [{ role: 'user', content: text }], chatTurn: 1, chatMetadata: {}, maxRecursionPasses,
});
const active = (fields: Partial<WorldInfoEntryView>, text = 'The dragon sleeps', random = () => 0.5) => createLoreMatcher({
  entries: [entry('e', fields)], forcedIds: new Set(), maxRecursionPasses: 0,
  scanWindow: () => [text], contentOf: value => value.content, random,
}).final().isActive('e');

describe('injected lore needs a key match, like Risu loadLoreBookV3Prompt', () => {
  const injectors = (key: string[], constant = false) => [
    entry('target', { content: 'BASE', constant: true }),
    entry('lore', { key, constant, content: '@@inject_lore target\nEXTRA' }),
    entry('at', { key, constant, content: '@@inject_at description\nAT' }),
    entry('slot', { key, constant, content: '@@position pt_x\nSLOT' }),
  ];

  test('an unmatched entry contributes nothing and stays out of the prompt', () => {
    const result = run(injectors(['phoenix']));
    expect(result.mutated).toEqual([]);
    expect(result.injectAt).toEqual([]);
    expect(result.positionPt).toEqual([]);
    expect([...result.disabled].sort()).toEqual(['at', 'lore', 'slot']);
  });

  test.each([['a matching key', ['Dragon'], false], ['an always-active entry', [], true]] as const)('%s injects', (_name, key, constant) => {
    const result = run(injectors([...key], constant));
    expect(result.mutated).toEqual([{ entryId: 'target', content: 'BASE EXTRA' }]);
    expect(result.injectAt.map(plan => plan.content)).toEqual(['AT']);
    expect(result.positionPt).toEqual([{ name: 'x', content: 'SLOT' }]);
  });

  test('inline @@activate and @@dont_activate override the keys', () => {
    expect(run([entry('slot', { key: ['phoenix'], content: '@@position pt_x\n@@activate\nSLOT' })]).positionPt).toHaveLength(1);
    expect(run([entry('slot', { key: ['dragon'], content: '@@position pt_x\n@@dont_activate\nSLOT' })]).positionPt).toEqual([]);
  });

  test('a key found only in another active entry needs recursion', () => {
    const entries = [entry('lair', { key: ['dragon'], content: 'It guards gold' }), entry('slot', { key: ['gold'], content: '@@position pt_x\nSLOT' })];
    expect(run(entries).positionPt).toEqual([]);
    expect(run(entries, undefined, 1).positionPt).toHaveLength(1);
    expect(run([entries[0]!, { ...entries[1]!, exclude_recursion: true }], undefined, 1).positionPt).toEqual([]);
    expect(run([{ ...entries[0]!, prevent_recursion: true }, entries[1]!], undefined, 1).positionPt).toEqual([]);
  });

  test('an entry placed with inject_at can be extended too', () => {
    const at = entry('note', { key: ['dragon'], content: '@@inject_at description\nAT' });
    const lore = entry('lore', { constant: true, content: '@@inject_lore note\nEXTRA' });
    expect(run([at, lore]).injectAt.map(plan => plan.content)).toEqual(['AT EXTRA']);
    const other = entry('b', { comment: 'note', key: ['dragon'], content: 'B', priority: -1 });
    expect(run([{ ...at, key: ['phoenix'] }, other, lore]).mutated).toEqual([{ entryId: 'b', content: 'B EXTRA' }]);
  });

  test('of two targets with one name the active one is extended', () => {
    const result = run([
      entry('a', { comment: 'target', key: ['phoenix'], content: 'A', priority: 2 }),
      entry('b', { comment: 'target', key: ['dragon'], content: 'B', priority: 1 }),
      entry('lore', { constant: true, content: '@@inject_lore target\nEXTRA' }),
    ]);
    expect(result.mutated).toEqual([{ entryId: 'b', content: 'B EXTRA' }]);
  });
});

describe('additional and exclude keys also read activated entries, like Risu searchMatch', () => {
  const lair = entry('lair', { key: ['dragon'], content: 'It guards gold' });
  const keyed = (content: string, fields: Partial<WorldInfoEntryView> = {}) => entry('e', { key: ['dragon'], content, ...fields });
  const disabled = (entries: WorldInfoEntryView[], passes = 1) => run(entries, undefined, passes).disabled;

  test('an additional key is found in an activated entry', () => {
    expect(disabled([lair, keyed('@@additional_keys gold\nE')])).toEqual([]);
    expect(disabled([lair, keyed('@@additional_keys gold\nE')], 0)).toEqual(['e']);
    expect(disabled([lair, keyed('@@additional_keys silver\nE')])).toEqual(['e']);
    expect(disabled([{ ...lair, key: ['phoenix'] }, keyed('@@additional_keys gold\nE')])).toEqual(['e']);
    expect(disabled([lair, keyed('@@additional_keys gold\n@@no_recursive_search\nE')])).toEqual(['e']);
  });

  test('an excluded key in an entry activated earlier vetoes, a later one comes too late', () => {
    const at = (value: WorldInfoEntryView, index: number) => ({ ...value, extensions: { _risu_array_index: index } });
    const excluding = keyed('@@exclude_keys gold\nE');
    expect(disabled([at(excluding, 1), at(lair, 0)])).toEqual(['e']);
    expect(disabled([at(excluding, 0), at(lair, 1)])).toEqual([]);
  });

  test('an unmatched entry whose extra keys pass is left to the host', () => {
    expect(disabled([keyed('@@exclude_keys gold\nE', { key: ['phoenix'] })])).toEqual([]);
  });

  test('a probability belongs to the host unless the entry is injected', () => {
    const never = { use_probability: true, probability: 0 };
    expect(disabled([lair, keyed('@@additional_keys gold\nE', never)])).toEqual([]);
    expect(run([entry('slot', { key: ['dragon'], content: '@@position pt_x\nSLOT', ...never })]).positionPt).toEqual([]);
  });
});

describe('chats shorter than the scan depth', () => {
  const chat = ['first dragon', 'second', 'third'].map(content => ({ role: 'user' as const, content }));
  const scan = (fields: Partial<WorldInfoEntryView>, defaultScanDepth: number | null, messages = chat) => runWorldInfoInterceptor({
    entries: [entry('e', { key: ['dragon'], extensions: { _risu_source_hash: 'x' }, ...fields })],
    messages: [{ role: 'assistant', content: 'greeting', is_greeting: true }, ...messages], chatTurn: 1, chatMetadata: {}, defaultScanDepth,
  }).disabled;

  test('only the newest messages count, as in Risu', () => {
    expect(scan({}, 3)).toEqual([]);
    expect(scan({}, 4)).toEqual(['e']);
    expect(scan({}, 5)).toEqual(['e']);
    expect(scan({}, 6)).toEqual([]);
    expect(scan({}, null)).toEqual([]);
    expect(scan({}, 4, chat.slice(0, 1))).toEqual([]);
  });

  test('secondary keys, scan depth and matches inside the window', () => {
    expect(scan({ key: ['third'], selective: true, selective_logic: 2, keysecondary: ['dragon'] }, 4)).toEqual(['e']);
    expect(scan({ scan_depth: 5 }, 3)).toEqual(['e']);
    expect(scan({ key: ['dragon', 'third'] }, 4)).toEqual([]);
  });

  test('always-active entries and entries not imported from Risu are left alone', () => {
    expect(scan({ constant: true }, 4)).toEqual([]);
    expect(scan({ extensions: {} }, 4)).toEqual([]);
  });
});

describe('key matching', () => {
  test('ignores case, spaces and comment macros', () => {
    expect(active({ key: ['Dra gon'] })).toBe(true);
    expect(active({ key: ['dragon'] }, 'The {{// dragon }}cat')).toBe(false);
  });
  test('whole words, regex and secondary keys', () => {
    expect(active({ key: ['drag'], match_whole_words: true })).toBe(false);
    expect(active({ key: ['dragon'], match_whole_words: true })).toBe(true);
    expect(active({ key: ['/DRAG\\w+/i'], use_regex: true })).toBe(true);
    expect(active({ key: ['('], use_regex: true })).toBe(false);
    expect(active({ key: ['dragon'], selective: true, selective_logic: 2, keysecondary: ['wakes', 'sleeps'] })).toBe(true);
    expect(active({ key: ['dragon'], selective: true, selective_logic: 0, keysecondary: ['wakes', 'sleeps'] })).toBe(false);
    expect(active({ key: ['dragon'], selective: true, selective_logic: 1, keysecondary: ['wakes', 'sleeps'] })).toBe(false);
    expect(active({ key: ['dragon'], selective: true, selective_logic: 3, keysecondary: ['wakes', 'sleeps'] })).toBe(true);
    expect(active({ key: ['dragon'], selective: true, keysecondary: ['wakes'] })).toBe(false);
  });
  test('probability is rolled once and also applies to always-active entries', () => {
    expect(active({ constant: true, use_probability: true, probability: 40 })).toBe(false);
    expect(active({ constant: true, use_probability: true, probability: 60 })).toBe(true);
  });
});
