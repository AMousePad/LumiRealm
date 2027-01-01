import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createChipMultiSelect, type ChipMultiSelectHandle } from '../../src/ui/chip-multi-select.js';
import { browser, button, closeBrowser, openBrowser, picker } from './library-dom.js';

let chips: ChipMultiSelectHandle;
beforeEach(openBrowser);
afterEach(() => { chips.destroy(); closeBrowser(); });

const removeButtons = (): HTMLButtonElement[] =>
  [...chips.root.querySelectorAll('button')].filter(node => node.getAttribute('aria-label')?.startsWith('Remove '));

test('keeps a 500-item selection compact and supports select all and clear', () => {
  const items = Array.from({ length: 500 }, (_, index) => ({ value: `card-${index}`, label: `Card ${index}` }));
  const changes: number[] = [];
  chips = createChipMultiSelect({ items, selectedValues: items.map(item => item.value), onChange: values => changes.push(values.length) });
  document.body.append(chips.root);

  expect(removeButtons()).toHaveLength(8);
  expect(chips.root.textContent).toContain('500 selected');
  button('+492 more', chips.root).click();
  expect(removeButtons()).toHaveLength(500);
  button('Show less', chips.root).click();
  expect(removeButtons()).toHaveLength(8);

  button('Clear', chips.root).click();
  expect(chips.getSelectedValues()).toEqual([]);
  button('Select all', chips.root).click();
  expect(chips.getSelectedValues()).toHaveLength(500);
  expect(changes).toEqual([0, 500]);
});

test('choosing a selected item in the list removes it', () => {
  chips = createChipMultiSelect({
    items: [{ value: 'alpha', label: 'Alpha' }, { value: 'beta', label: 'Beta' }], selectedValues: ['alpha'], onChange: () => {},
  });
  document.body.append(chips.root);
  const list = picker(chips.root);
  list.open();
  const search = list.panel.querySelector('input')!;
  search.value = 'Alpha';
  search.dispatchEvent(new browser.Event('input') as never);
  expect(list.options()).toEqual([{ value: 'alpha', text: 'AlphaSelected - choose to remove' }]);
  list.pick('alpha');
  expect(chips.getSelectedValues()).toEqual([]);
});

test('an unknown value is shown and can be removed', () => {
  chips = createChipMultiSelect({ items: [{ value: 'alpha', label: 'Alpha' }], selectedValues: ['gone', 'alpha'], onChange: () => {} });
  document.body.append(chips.root);
  button('Remove gone', chips.root).click();
  expect(chips.getSelectedValues()).toEqual(['alpha']);
});
