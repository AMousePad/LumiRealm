import { expect, test } from 'bun:test';
import { buildEvaluatorContext } from '../../src/interpreter/evaluator/context.js';
import { evaluate } from '../../src/interpreter/evaluator/scanner.js';

function render(template: string, description = ''): { text: string; writes: Record<string, string | null> } {
  const writes: Record<string, string | null> = {};
  const text = evaluate(template, buildEvaluatorContext({
    chatId: 'chat', userName: 'User', charName: 'Character', character: { description },
    chat: {}, variables: { local: { n: '1' } }, commit: true, runVar: true,
    localVarSink: (name, value) => { writes[name] = value; },
  }));
  return { text, writes };
}

test.each([
  ['a return in an untaken arm does not end the template', 'A{{#when::0}}{{return::GONE}}{{/when}}B', 'AB'],
  ['a return in an untaken else does not end the template', 'A{{#when::1}}x{{:else}}{{return::GONE}}{{/when}}B', 'AxB'],
  ['a call in a pure block stays literal', '{{#func f}}x{{/func}}{{#pure}}{{call::f}}{{/pure}}', '{{call::f}}'],
  ['a nested block in an untaken arm keeps its own else', '{{#when::0}}{{#when::1}}a{{:else}}b{{/when}}{{:else}}c{{/when}}', 'c'],
  ['an else inside another block is not a branch', '{{#when::1}}a{{#pure}}{{:else}}{{/pure}}{{/when}}', 'a{{:else}}'],
  ['the else line goes with the untaken arm', '{{#when::0}}\na\n{{:else}}\nb\n{{/when}}', 'b'],
  ['an unclosed block is marked', 'a{{#when::1}}b', 'a<b'],
  ['dollar patterns in each items follow the script engine', '{{#each ["$&"] as v}}[{{slot::v}}]{{/each}}', '[{{slot::v}}]'],
] as const)('%s', (_name, template, expected) => {
  expect(render(template).text).toBe(expected);
});

test('variable writes in untaken arms do not run', () => {
  const { text, writes } = render('{{#when::0}}{{setvar::a::1}}{{addvar::n::5}}{{:else}}{{setvar::b::2}}{{/when}}{{#if 0}}{{setvar::c::3}}{{/if}}{{getvar::n}}');
  expect(text).toBe('1');
  expect(writes).toEqual({ b: '2' });
});

test('functions defined while a field renders stay in that field', () => {
  expect(render('{{description}}{{call::f}}', '{{#func f}}x{{/func}}{{call::f}}').text).toBe('x{{call::f}}');
});
