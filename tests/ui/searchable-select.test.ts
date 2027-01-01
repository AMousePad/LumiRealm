import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { createSearchableSelect, type SearchableSelectItem } from '../../src/ui/searchable-select.js';

const NAMES = ['document', 'window', 'requestAnimationFrame'] as const;
const saved = new Map<string, unknown>();
let page: Window;

beforeEach(() => {
  page = new Window();
  const next: Record<string, unknown> = { document: page.document, window: page, requestAnimationFrame: (run: () => void) => { run(); return 0; } };
  for (const name of NAMES) { saved.set(name, (globalThis as Record<string, unknown>)[name]); (globalThis as Record<string, unknown>)[name] = next[name]; }
});
afterEach(() => {
  for (const name of NAMES) (globalThis as Record<string, unknown>)[name] = saved.get(name);
});

function open(items: SearchableSelectItem[]) {
  const picked: (string | null)[] = [];
  const select = createSearchableSelect({ items, onChange: value => picked.push(value) });
  document.body.append(select.root);
  select.root.click();
  const search = document.querySelector<HTMLInputElement>('[role=combobox]')!;
  const press = (key: string, init: { isComposing?: boolean } = {}): void => {
    search.dispatchEvent(new page.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: init.isComposing ?? false }) as unknown as Event);
  };
  return { picked, press, active: () => search.getAttribute('aria-activedescendant')?.split('-').pop() ?? null, expanded: () => select.root.getAttribute('aria-expanded') };
}
const item = (value: string, disabled = false): SearchableSelectItem => ({ value, label: value, disabled });

test('a list with only disabled items ignores every key', () => {
  const { press, picked, active } = open([item('a', true), item('b', true)]);
  for (const key of ['Home', 'ArrowDown', 'End', 'ArrowUp', 'Enter']) press(key);
  expect(active()).toBeNull();
  expect(picked).toEqual([]);
});

test('keys move over enabled items only, and wrap', () => {
  const { press, active, picked } = open([item('a', true), item('b'), item('c', true), item('d'), item('e', true)]);
  expect(active()).toBe('1');
  press('ArrowDown');
  expect(active()).toBe('3');
  press('ArrowDown');
  expect(active()).toBe('1');
  press('ArrowUp');
  expect(active()).toBe('3');
  press('Home');
  expect(active()).toBe('1');
  press('End');
  expect(active()).toBe('3');
  press('Enter');
  expect(picked).toEqual(['d']);
});

test('Enter while composing text does not pick', () => {
  const { press, picked } = open([item('a')]);
  press('Enter', { isComposing: true });
  expect(picked).toEqual([]);
});

test('Escape closes the list without reaching a surrounding dialog', () => {
  const { press, expanded } = open([item('a')]);
  let reached = 0;
  document.addEventListener('keydown', () => { reached++; });
  press('Escape');
  expect(expanded()).toBe('false');
  expect(reached).toBe(0);
});
