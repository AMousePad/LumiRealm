import { el, notice } from '../kit/elements.js';
import { createSearchableSelect, type SearchableSelectHandle, type SearchableSelectItem } from '../searchable-select.js';
import type { Connection } from './store.js';

let nextId = 0;
const uniqueId = (): string => `lr-setting-${++nextId}`;

export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : many}`;
}

/** Accepts a decimal comma. Whole numbers may also group thousands with commas. Returns NaN for anything else. */
export function parseNumber(text: string, whole: boolean): number {
  if (whole && /^\d{1,3}(,\d{3})+$/.test(text)) return Number(text.replaceAll(',', ''));
  return Number(text.replace(',', '.'));
}

/** Ends backend text with exactly one period. */
export function sentence(text: string): string {
  return `${text.trim().replace(/[.\s]+$/, '')}.`;
}

/** Names the picker by its label and its current value, which a plain aria-label would hide. */
export function pickerField(label: string, hint: string | null, select: SearchableSelectHandle): HTMLDivElement {
  const title = el('span', 'lr-field-label', label);
  title.id = uniqueId();
  const value = select.root.querySelector<HTMLElement>('.lr-select-label')!;
  value.id = uniqueId();
  select.root.setAttribute('aria-labelledby', `${title.id} ${value.id}`);
  return el('div', 'lr-field', el('div', 'lr-field-copy', title, hint ? el('small', 'lr-muted', hint) : null), select.root);
}

export interface TextSettingOptions {
  readonly label: string;
  readonly placeholder: string;
  readonly hint?: string;
  readonly inputMode?: 'numeric' | 'decimal';
  readonly multiline?: boolean;
  /** Sends the trimmed text, or returns why it cannot be used. */
  readonly save: (text: string) => string | null;
  readonly isPending: () => boolean;
  readonly isRejected: () => boolean;
}

export interface TextSettingHandle {
  readonly root: HTMLDivElement;
  sync(value: string): void;
  discard(): void;
}

/** Text field that saves on Enter or blur and reverts on Escape. */
export function textSetting(options: TextSettingOptions): TextSettingHandle {
  const input = options.multiline ? el('textarea', 'lr-textarea lr-setting-prompt') : el('input', 'lr-input');
  input.id = uniqueId();
  input.placeholder = options.placeholder;
  input.spellcheck = false;
  input.autocomplete = 'off';
  if (options.inputMode) input.inputMode = options.inputMode;
  const label = el('label', 'lr-field-label', options.label);
  label.htmlFor = input.id;
  const status = el('small', 'lr-save-state');
  status.setAttribute('role', 'status');
  const root = el('div', `lr-field${options.multiline ? ' lr-field-wide' : ''}`,
    el('div', 'lr-field-copy', el('div', 'lr-setting-title', label, status), options.hint ? el('small', 'lr-muted', options.hint) : null), input);

  let shown = '';
  let draft = false;
  let waiting = false;
  let failed = false;

  function mark(text: string, bad = false): void {
    failed = bad;
    status.textContent = text;
    status.classList.toggle('lr-save-failed', failed);
    input.setAttribute('aria-invalid', String(failed));
  }

  function discard(): void {
    draft = false;
    input.value = shown;
    mark('');
  }

  function commit(): void {
    if (!draft) { input.value = shown; return; }
    const text = input.value.trim();
    if (text === shown) { discard(); return; }
    draft = false;
    waiting = true;
    mark('Saving…');
    const problem = options.save(text);
    if (problem === null) return;
    draft = true;
    waiting = false;
    mark(problem, true);
  }

  input.addEventListener('input', () => { draft = true; mark(''); });
  input.addEventListener('blur', commit);
  (input as HTMLElement).addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      discard();
      input.blur();
    }
  });

  return {
    root,
    discard,
    sync(value) {
      shown = value;
      if (waiting && !options.isPending()) {
        waiting = false;
        if (options.isRejected()) {
          draft = true;
          mark('Not saved', true);
        } else if (!draft) {
          input.value = value;
          mark('Saved');
        }
      }
      // A rejected save can still turn up later when the error belonged to something else.
      if (failed && input.value.trim() === value) {
        draft = false;
        mark('Saved');
      }
      if (!draft && (waiting || document.activeElement !== input)) input.value = value;
    },
  };
}

/** `error` says why the last attempt to read the list failed. What was read before is kept. */
export interface ConnectionList {
  readonly connections: readonly Connection[] | null;
  readonly error: string | null;
}

export interface ConnectionPickerOptions {
  readonly label: string;
  readonly none: string;
  /** Whether "no specific connection" stays pickable without any connection to fall back on. */
  readonly noneAlways?: boolean;
  readonly noun: string;
  readonly onPick: (id: string) => void;
}

export interface ConnectionPickerHandle {
  readonly root: HTMLDivElement;
  sync(list: ConnectionList, savedId: string | null): void;
  destroy(): void;
}

const shortId = (id: string): string => `${id.slice(0, 8)}…`;

export function describeConnection(connections: readonly Connection[] | null, id: string | null): string {
  if (id === null) return '(default)';
  return connections?.find(connection => connection.id === id)?.name ?? `${shortId(id)} (unknown)`;
}

function connectionItems(options: ConnectionPickerOptions, { connections, error }: ConnectionList, savedId: string | null): SearchableSelectItem[] {
  const loading = { value: '', label: error ? `Could not load ${options.noun}` : `Loading ${options.noun}…`, disabled: true };
  if (connections === null) return savedId === null && options.noneAlways ? [{ value: '', label: options.none }] : [loading];
  const none = connections.length > 0 || options.noneAlways
    ? { value: '', label: options.none }
    : { value: '', label: 'No connections. Add one in Lumiverse.', disabled: true };
  const items: SearchableSelectItem[] = [none, ...connections.map(connection => ({
    value: connection.id,
    label: `${connection.name}${connection.is_default ? ' [default]' : ''}`,
    secondary: `${connection.provider}${connection.model ? ` / ${connection.model}` : ''}`,
  }))];
  if (savedId !== null && !connections.some(connection => connection.id === savedId)) {
    items.push({ value: savedId, label: `${shortId(savedId)} (deleted? unknown)` });
  }
  return items;
}

export function connectionPicker(options: ConnectionPickerOptions): ConnectionPickerHandle {
  let key = '';
  const select = createSearchableSelect({
    items: [],
    placeholder: `Loading ${options.noun}…`,
    searchPlaceholder: `Search ${options.noun}…`,
    emptyMessage: `No matching ${options.noun}`,
    onChange: value => options.onPick(value ?? ''),
  });
  const problem = el('div');
  return {
    root: el('div', 'lr-stack lr-stack-tight', pickerField(options.label, null, select), problem),
    sync(list, savedId) {
      const { connections, error } = list;
      if (problem.dataset['shows'] !== (error ?? '')) {
        problem.dataset['shows'] = error ?? '';
        problem.replaceChildren(...(error ? [notice(`Could not load ${options.noun}: ${sentence(error)}`, { tone: 'bad' })] : []));
        problem.hidden = !error;
      }
      const items = connectionItems(options, list, savedId);
      const nextKey = JSON.stringify(items);
      // Replacing the items of an open list resets its highlight.
      if (nextKey !== key) select.setItems(items);
      key = nextKey;
      const value = connections === null ? '' : savedId ?? '';
      if (select.getValue() !== value) select.setValue(value);
    },
    destroy: () => select.destroy(),
  };
}
