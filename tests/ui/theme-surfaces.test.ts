import { expect, test } from 'bun:test';
import { STYLES } from '../../src/ui/styles.js';
import realm from '../../src/realm/styles.css' with { type: 'text' };

const css = STYLES + realm;
const rule = (selector: string): string => css.split('\n').find(line => line.startsWith(selector + ' {')) ?? '';

test('the drawer panel paints no background, so the glass of the host stays visible', () => {
  expect(rule('.lr-root')).toContain('container: lr-root');
  expect(rule('.lr-root')).not.toContain('background');
});

test('surfaces use only colors that the theme engine of the host updates', () => {
  expect(css).not.toContain('--lumiverse-bg-opaque');
  for (const selector of ['.lr-select-panel', '.lr-toast', '.lr-bridge-banner', '.lr-progress-card', '.lr-capture-panel', '.lr-realm-pager', '.lr-realm-toast']) {
    expect(rule(selector)).toContain('background: var(--lr-float);');
    expect(rule(selector)).toContain(' backdrop-filter: var(--lr-float-filter);');
  }
});
