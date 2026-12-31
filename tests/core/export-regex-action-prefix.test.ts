import { expect, test } from 'bun:test';
import { reconcileRegexScripts } from '../../src/core/export/regex-back-projection.js';
import { mapRegex } from '../../src/core/mappers/regex.js';
import type { CustomScript } from '../../src/core/schemas/customscript.js';

const uuid = () => 'id';
const rule = (fields: Partial<CustomScript>): CustomScript =>
  ({ comment: 'rule', in: 'x', out: 'y', type: 'editdisplay', ...fields }) as CustomScript;

const exportEdited = (source: CustomScript, edit: (replace: string) => string): unknown => {
  const { rows } = mapRegex([source], { characterId: 'c', uuid });
  const row = { ...rows[0]!, replace_string: edit(rows[0]!.replace_string) };
  return reconcileRegexScripts([source], [row], 'c', uuid).scripts[0]!.out;
};

test('an edited repeat_back rule keeps a single action prefix', () => {
  expect(exportEdited(rule({ out: '@@repeat_back end' }), (s) => s.replace('end', 'start')))
    .toBe('@@repeat_back start');
});

test('an edited move rule gets its action prefix back', () => {
  expect(exportEdited(rule({ out: '@@move_top old' }), () => 'new')).toBe('@@move_top new');
});
