import { afterEach, beforeEach, expect, test } from 'bun:test';
import { moduleItems, paintTranslated, timeAgo } from '../../src/ui/library/names.js';
import { visibleTimeout } from '../../src/ui/library/visible-timeout.js';
import { browser, closeBrowser, mod, openBrowser, tick } from './library-dom.js';

beforeEach(openBrowser);
afterEach(closeBrowser);

test('a late translation is dropped when the text has changed since', async () => {
  const node = document.createElement('span');
  const waiting: ((text: string) => void)[] = [];
  const paint = (text: string): void => paintTranslated(node, text, undefined, () => new Promise(resolve => waiting.push(resolve)), shown => { node.textContent = shown; });
  paint('하나');
  paint('둘');
  waiting[0]!('One');
  await tick();
  expect(node.textContent).toBe('둘');
  waiting[1]!('Two');
  await tick();
  expect(node.textContent).toBe('Two');
  paint('둘');
  expect(node.textContent).toBe('Two');
  expect(waiting).toHaveLength(2);
});

test('picker items find both languages and put the newest module first', () => {
  expect(moduleItems([mod('old', 'Old', { uploaded_at: 1 }), mod('new', '모듈', { uploaded_at: 2, translatedName: 'Module' }), mod('blank', '', { uploaded_at: 0 })])).toEqual([
    { value: 'new', label: 'Module', secondary: '모듈', searchTerms: ['모듈'] },
    { value: 'old', label: 'Old' },
    { value: 'blank', label: 'blank' },
  ]);
});

test('times read as plain words', () => {
  const ago = (ms: number): string => timeAgo(Date.now() - ms);
  expect([ago(0), ago(5 * 60_000), ago(25 * 3_600_000), ago(3 * 86_400_000)]).toEqual(['just now', '5 minutes ago', 'yesterday', '3 days ago']);
});

test('the server timeout only counts while the page is visible', async () => {
  let state = 'hidden';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  const show = (next: string): void => { state = next; document.dispatchEvent(new browser.Event('visibilitychange') as never); };
  let fired = 0;
  visibleTimeout(() => { fired++; }, 60);
  await tick(90);
  expect(fired).toBe(0);
  show('visible');
  await tick(20);
  show('hidden');
  await tick(90);
  expect(fired).toBe(0);
  show('visible');
  await tick(90);
  expect(fired).toBe(1);
  const cancel = visibleTimeout(() => { fired++; }, 20);
  cancel();
  show('visible');
  await tick(40);
  expect(fired).toBe(1);
});
