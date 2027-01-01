import { badge, button, el, setButtonLabel } from '../kit/elements.js';
import { place } from './dom.js';

const PREVIEW_CHARS = 200;
const PREVIEW_LINES = 6;

interface ReadonlyRow {
  readonly node: HTMLElement;
  set(value: string | null): void;
}

function createRow(key: string): ReadonlyRow {
  const text = el('div', 'lr-var-text');
  let value: string | null = null;
  let open = false;
  const more = button('Show all', () => { open = !open; paint(); }, { variant: 'quiet', small: true });
  const name = el('span', 'lr-var-name', key);
  name.title = key;
  const node = el('div', 'lr-var lr-var-readonly', el('div', 'lr-var-head', name), el('div', 'lr-var-value', text, more));

  function paint(): void {
    const full = value ?? '';
    const preview = full.slice(0, PREVIEW_CHARS).split('\n').slice(0, PREVIEW_LINES).join('\n');
    const cut = preview.length < full.length;
    text.replaceChildren(value === null ? badge('null', 'neutral', 'Never set') : full === '' ? badge('Empty') : cut && !open ? `${preview}…` : full);
    more.hidden = !cut;
    setButtonLabel(more, open ? 'Show less' : 'Show all');
    more.setAttribute('aria-expanded', String(open));
    more.setAttribute('aria-label', `${open ? 'Show less' : 'Show all'} of ${key}`);
  }

  return { node, set(next) { value = next; paint(); } };
}

export interface ReadonlyScope {
  readonly root: HTMLElement;
  /** Returns how many keys the scope holds in total. */
  render(values: Readonly<Record<string, string | null>>, matches: (key: string, value: string | null) => boolean, filtering: boolean): number;
}

export function createReadonlyScope(title: string): ReadonlyScope {
  const rows = new Map<string, ReadonlyRow>();
  const count = el('span', 'lr-count');
  const list = el('div', 'lr-list');
  const empty = el('p', 'lr-muted');
  const root = el('section', 'lr-stack lr-stack-tight', el('h3', 'lr-var-scope', title, count), list, empty);
  root.setAttribute('aria-label', `${title} variables`);
  return {
    root,
    render(values, matches, filtering) {
      const keys = Object.keys(values).sort((a, b) => a.localeCompare(b));
      const shown = keys.filter(key => matches(key, values[key]!));
      for (const key of rows.keys()) if (!(key in values)) rows.delete(key);
      place(list, shown.map(key => {
        const row = rows.get(key) ?? createRow(key);
        rows.set(key, row);
        row.set(values[key]!);
        return row.node;
      }));
      count.textContent = filtering ? `${shown.length} of ${keys.length}` : String(shown.length);
      list.hidden = shown.length === 0;
      empty.hidden = shown.length > 0;
      empty.textContent = filtering ? 'No matches.' : 'Nothing here.';
      return keys.length;
    },
  };
}
