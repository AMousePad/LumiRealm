import { expect, test } from 'bun:test';
import { reconcileRegexScripts } from '../../src/core/export/regex-back-projection.js';
import { mapRegex } from '../../src/core/mappers/regex.js';
import type { CustomScript } from '../../src/core/schemas/customscript.js';

const uuid = () => 'id';
const rule = (fields: Partial<CustomScript>): CustomScript =>
  ({ comment: 'rule', in: 'x', out: 'y', type: 'editdisplay', ...fields }) as CustomScript;

function exportWithFlags(source: CustomScript, flags: string): CustomScript {
  const { rows } = mapRegex([source], { characterId: 'c', uuid });
  return reconcileRegexScripts([source], [{ ...rows[0]!, flags }], 'c', uuid).scripts[0]!;
}

test('an edited flag survives the export of a rule without custom flags', () => {
  const exported = exportWithFlags(rule({ ableFlag: false }), 'gi');
  expect(mapRegex([exported], { characterId: 'c', uuid }).rows[0]!.flags).toBe('gi');
});

test('an edited flag keeps the source meta tags', () => {
  const exported = exportWithFlags(rule({ in: '{{user}}', flag: '<cbs><order 5>g', ableFlag: true }), 'gi');
  expect(exported.flag).toBe('<cbs><order 5>gi');
});
