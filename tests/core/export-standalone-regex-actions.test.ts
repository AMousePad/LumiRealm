import { expect, test } from 'bun:test';
import { reconcileRegexScripts } from '../../src/core/export/regex-back-projection.js';
import { mapRegex } from '../../src/core/mappers/regex.js';
import type { CustomScript } from '../../src/core/schemas/customscript.js';

const uuid = () => 'id';
const rule = (fields: Partial<CustomScript>): CustomScript =>
  ({ comment: 'rule', in: 'x', out: 'y', type: 'editdisplay', ...fields }) as CustomScript;

function exportStandalone(source: CustomScript): CustomScript {
  const { rows } = mapRegex([source], { characterId: 'c', uuid });
  const live = rows.map((row) => ({
    ...row,
    metadata: { _risu: { ...(row.metadata['_risu'] as Record<string, unknown>), imported_regex: true } },
  }));
  return reconcileRegexScripts([], live, 'c', uuid).scripts[0]!;
}

test('a standalone move rule keeps its action', () => {
  expect(exportStandalone(rule({ out: '@@move_top moved' })).out).toBe('@@move_top moved');
});

test('standalone flag actions and order are written back as meta tags', () => {
  const exported = exportStandalone(rule({ in: '{{user}}', flag: '<cbs,move_bottom><order 5>i', ableFlag: true }));
  expect(exported.flag).toBe('<cbs,move_bottom,order 5>i');
  expect(exported.out).toBe('y');
});

test('a standalone rule without actions is unchanged', () => {
  expect(exportStandalone(rule({ flag: 'gi', ableFlag: true }))).toMatchObject({ out: 'y', flag: 'gi' });
});
