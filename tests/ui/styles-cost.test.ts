import { expect, test } from 'bun:test';
import { REALM_STYLES } from '../../src/realm/styles.js';
import { STYLES } from '../../src/ui/styles.js';

test('no selector has to be tried on every element of the host page', () => {
  const css = (STYLES + REALM_STYLES).replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{};]+)\{/g)].flatMap(m => m[1]!.trim().split(/,\s*(?![^(]*\))/));
  expect(selectors.length).toBeGreaterThan(300);
  expect(selectors.filter(s => /^:has\(/.test(s) || /[^>+~\s]\s+\*(?:::\w+)?$/.test(s))).toEqual([]);
});
