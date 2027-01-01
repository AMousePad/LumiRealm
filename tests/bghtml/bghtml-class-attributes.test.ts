import { expect, test } from 'bun:test';
import { rewriteHtmlClasses, splitAndRewriteBgBundle } from '../../src/core/mappers/html-classes.js';

test('unquoted and uppercase class attributes match the prefixed stylesheet', () => {
  const bundle = splitAndRewriteBgBundle('<style>.hud{color:red}</style><p class=hud>a</p><p CLASS="hud">b</p>');
  expect(bundle.css).toContain('.x-risu-hud');
  expect(bundle.html).toBe('<p class="x-risu-hud">a</p><p class="x-risu-hud">b</p>');
});

test('only real class attributes are rewritten', () => {
  for (const html of ['<p data-class="hud">a</p>', '<p title=\'class="hud"\'>a</p>', 'text class="hud"']) {
    expect(rewriteHtmlClasses(html)).toBe(html);
  }
});
