import { expect, test } from 'bun:test';
import { REALM_STYLES } from '../../src/realm/styles.js';
import { STYLES } from '../../src/ui/styles.js';

test('no selector has to be tried on every element of the host page', () => {
  const css = (STYLES + REALM_STYLES).replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{};]+)\{/g)].flatMap(m => m[1]!.trim().split(/,\s*(?![^(]*\))/));
  expect(selectors.length).toBeGreaterThan(300);
  expect(selectors.filter(s => /^:has\(/.test(s) || /[^>+~\s]\s+\*(?:::\w+)?$/.test(s))).toEqual([]);
});

test('no selector can match an element of a card', () => {
  const css = (STYLES + REALM_STYLES).replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
  const selectors = [...css.matchAll(/([^{};]+)\{/g)].map(m => m[1]!.trim()).filter(s => !s.startsWith('@')).flatMap(s => s.split(/,\s*(?![^(]*\))/));
  expect(selectors.filter(s => !/\.lr-/.test(s) && !/^\[class\*="lr-"\]\[data-tone=\w+\]$/.test(s))).toEqual([]);
});
