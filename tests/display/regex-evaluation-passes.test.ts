import { expect, test } from 'bun:test';
import { applyRegexScriptsCore, evaluateScriptText, type RegexCoreScript } from '../../src/core/regex/regex-core.js';

const rule = (find_regex: string, replace_string: string, extra: Partial<RegexCoreScript> = {}): RegexCoreScript => ({
  find_regex, replace_string, flags: 'g', substitute_macros: 'none', placement: ['ai_output'], target: 'prompt',
  min_depth: null, max_depth: null, trim_strings: [], risuActions: [], ...extra,
});
function run(content: string, scripts: RegexCoreScript[], evaluateFirst = false, previousContent?: string) {
  const seen: string[] = [];
  const evalTemplate = (text: string) => { seen.push(text); return text.replace(/\{\{n(\d)\}\}/g, (_, n) => n === '9' ? 'end' : `{{n${Number(n) + 1}}}`); };
  return { output: applyRegexScriptsCore(content, scripts, { placement: 'ai_output', depth: 0, evalTemplate, evaluateFirst,
    ...(previousContent !== undefined ? { previousContent } : {}) }), passes: seen.length };
}

test('evaluation stops at five passes, at unchanged text, or when no macro is left', () => {
  expect(run('x', [rule('x', '{{n1}}')])).toEqual({ output: '{{n6}}', passes: 5 });
  expect(run('x', [rule('x', '{{n8}}')])).toEqual({ output: 'end', passes: 2 });
  expect(run('x', [rule('x', '{{other}}')])).toEqual({ output: '{{other}}', passes: 1 });
  expect(run('x', [rule('x', '{ <b>y</b> }')])).toEqual({ output: '{ <b>y</b> }', passes: 0 });
  expect(evaluateScriptText('plain', () => { throw new Error('unused'); })).toBe('plain');
});

test('a rule that changes nothing is not evaluated', () => {
  expect(run('a {{n1}}', [rule('zzz', 'y'), rule('a', 'a')])).toEqual({ output: 'a {{n1}}', passes: 0 });
});

test('the first Risu rule matches evaluated text only when the caller asks for it', () => {
  expect(run('{{n9}}', [rule('end', 'E')], true)).toEqual({ output: 'E', passes: 1 });
  expect(run('{{n9}}', [rule('end', 'E'), rule('zzz', 'y')], false)).toEqual({ output: '{{n9}}', passes: 0 });
  expect(run('{{n9}}', [rule('end', 'E', { placement: ['user_input'] })], true)).toEqual({ output: '{{n9}}', passes: 0 });
  const { risuActions: _unused, ...native } = rule('end', 'E');
  expect(run('{{n9}}', [native], true)).toEqual({ output: '{{n9}}', passes: 0 });
});

test('moved and repeated text is evaluated in place', () => {
  expect(run('ab', [rule('a', '{{n9}}', { matchActions: ['move_bottom'] })]).output).toBe('b\nend');
  expect(run('b', [rule('\\{\\{n9\\}\\}', '@@repeat_back start', { matchActions: ['repeat_back'], repeatRawMatch: true })], false, 'x {{n9}}').output).toBe('endb');
});
