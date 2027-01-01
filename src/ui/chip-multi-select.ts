import { badge, button, el, iconButton } from './kit/elements.js';
import {
  createSearchableSelect,
  type SearchableSelectHandle,
  type SearchableSelectItem,
} from './searchable-select.js';

export interface ChipMultiSelectItem extends SearchableSelectItem {
  readonly danger?: boolean;
}

export interface ChipMultiSelectOptions {
  readonly items: readonly ChipMultiSelectItem[];
  readonly selectedValues?: readonly string[];
  readonly placeholder?: string;
  readonly searchPlaceholder?: string;
  readonly emptySearchMessage?: string;
  readonly emptySelectionMessage?: string;
  readonly className?: string;
  readonly showBulkActions?: boolean;
  readonly collapsedChipLimit?: number;
  readonly onChange: (values: readonly string[]) => void;
}

export interface ChipMultiSelectHandle {
  readonly root: HTMLElement;
  getSelectedValues(): readonly string[];
  setSelectedValues(values: readonly string[]): void;
  setItems(items: readonly ChipMultiSelectItem[]): void;
  setDisabled(disabled: boolean): void;
  destroy(): void;
}

export function createChipMultiSelect(opts: ChipMultiSelectOptions): ChipMultiSelectHandle {
  let items = opts.items.slice();
  let selected = new Set(opts.selectedValues ?? []);
  let disabled = false;
  let expanded = false;
  let destroyed = false;
  const collapsedLimit = Math.max(1, opts.collapsedChipLimit ?? 8);

  const chips = el('div', 'lr-chips-list');
  const toolbar = el('div', 'lr-toolbar');
  const root = el('div', 'lr-chips' + (opts.className ? ` ${opts.className}` : ''), chips, toolbar);
  const count = badge('');
  const selectAllBtn = button('Select all', selectAll, { variant: 'quiet', small: true });
  const clearBtn = button('Clear', clearAll, { variant: 'quiet', small: true });

  let selector: SearchableSelectHandle;

  function selectedValues(): readonly string[] {
    return [...selected];
  }

  function itemByValue(): ReadonlyMap<string, ChipMultiSelectItem> {
    return new Map(items.map((item) => [item.value, item]));
  }

  function searchableItems(): readonly SearchableSelectItem[] {
    return items.map((item) => {
      if (!selected.has(item.value)) return item;
      const selectedHint = 'Selected - choose to remove';
      return {
        ...item,
        secondary: item.secondary ? `${item.secondary} · ${selectedHint}` : selectedHint,
      };
    });
  }

  function emitChange(): void {
    opts.onChange(selectedValues());
  }

  function toggleValue(value: string): void {
    const item = items.find((candidate) => candidate.value === value);
    if (!item || item.disabled || disabled) return;
    if (selected.has(value)) selected.delete(value);
    else selected.add(value);
    sync();
    emitChange();
  }

  selector = createSearchableSelect({
    items: searchableItems(),
    placeholder: opts.placeholder ?? 'Search and select…',
    searchPlaceholder: opts.searchPlaceholder ?? 'Search…',
    emptyMessage: opts.emptySearchMessage ?? 'No matches',
    onChange(value) {
      if (value !== null) toggleValue(value);
    },
  });
  toolbar.appendChild(selector.root);
  toolbar.appendChild(count);
  if (opts.showBulkActions !== false) {
    toolbar.appendChild(selectAllBtn);
    toolbar.appendChild(clearBtn);
  }

  function makeChip(value: string, item: ChipMultiSelectItem | undefined): HTMLElement {
    const text = item?.label ?? value;
    const label = el('span', 'lr-chip-label', text);
    label.title = item?.title ?? text;
    const remove = iconButton('close', `Remove ${text}`, () => {
      if (disabled) return;
      selected.delete(value);
      sync();
      emitChange();
    });
    remove.disabled = disabled;
    const chip = el('span', 'lr-chip', label, remove);
    chip.dataset['value'] = value;
    if (!item || item.danger) chip.classList.add('lr-chip-missing');
    return chip;
  }

  function renderChips(): void {
    chips.replaceChildren();
    const values = selectedValues();
    if (values.length === 0) {
      chips.appendChild(el('span', 'lr-muted', opts.emptySelectionMessage ?? 'None selected'));
      return;
    }

    const byValue = itemByValue();
    const visible = expanded ? values : values.slice(0, collapsedLimit);
    for (const value of visible) chips.appendChild(makeChip(value, byValue.get(value)));

    if (values.length > collapsedLimit) {
      const toggle = button(expanded ? 'Show less' : `+${values.length - collapsedLimit} more`, () => {
        expanded = !expanded;
        renderChips();
      }, { variant: 'quiet', small: true });
      toggle.disabled = disabled;
      chips.appendChild(toggle);
    }
  }

  function sync(): void {
    selector.setItems(searchableItems());
    selector.setValue(null);
    selector.setDisabled(disabled || items.length === 0);
    const selectable = items.filter((item) => !item.disabled);
    const allSelected = selectable.length > 0 && selectable.every((item) => selected.has(item.value));
    selectAllBtn.disabled = disabled || selectable.length === 0 || allSelected;
    clearBtn.disabled = disabled || selected.size === 0;
    count.textContent = `${selected.size} selected`;
    renderChips();
  }

  function selectAll(): void {
    if (disabled) return;
    for (const item of items) {
      if (!item.disabled) selected.add(item.value);
    }
    sync();
    emitChange();
  }

  function clearAll(): void {
    if (disabled || selected.size === 0) return;
    selected.clear();
    expanded = false;
    sync();
    emitChange();
  }

  sync();

  return {
    root,
    getSelectedValues: selectedValues,
    setSelectedValues(values) {
      selected = new Set(values);
      if (selected.size <= collapsedLimit) expanded = false;
      sync();
    },
    setItems(next) {
      items = next.slice();
      sync();
    },
    setDisabled(next) {
      disabled = next;
      sync();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      selector.destroy();
      root.replaceChildren();
    },
  };
}
