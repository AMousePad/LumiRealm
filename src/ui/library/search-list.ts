import { el, searchField, skeleton } from '../kit/elements.js';
import { matches } from './names.js';
import { RowList, type Row } from './rows.js';

const SEARCH_DEBOUNCE_MS = 80;

export interface SearchListOptions<T> {
  readonly placeholder: string;
  readonly loadingLabel: string;
  readonly empty: HTMLElement;
  /** The search field appears from this many items on. */
  readonly searchFrom: number;
  key(item: T): string;
  terms(item: T): readonly (string | null | undefined)[];
  createRow(item: T): Row<T>;
}

export interface SearchList<T> {
  readonly root: HTMLElement;
  render(items: readonly T[] | null): void;
  destroy(): void;
}

export function createSearchList<T>(opts: SearchListOptions<T>): SearchList<T> {
  let items: readonly T[] | null = null;
  let query = '';
  let timer: ReturnType<typeof setTimeout> | undefined;

  const search = searchField(opts.placeholder, value => {
    clearTimeout(timer);
    timer = setTimeout(() => { query = value; render(items); }, SEARCH_DEBOUNCE_MS);
  });
  search.input.spellcheck = false;
  const count = el('span', 'lr-muted lr-library-count');
  count.setAttribute('role', 'status');
  const toolbar = el('div', 'lr-toolbar', search.root, count);
  const noMatch = el('p', 'lr-muted');
  const list = el('div', 'lr-list');
  const loading = skeleton(3, opts.loadingLabel);
  const root = el('div', 'lr-stack lr-stack-tight', toolbar, loading, opts.empty, noMatch, list);
  const rows = new RowList<T>(list, opts.key, opts.createRow);

  function render(next: readonly T[] | null): void {
    items = next;
    const all = items ?? [];
    const filtering = query.trim() !== '';
    const visible = filtering ? all.filter(item => matches(query, ...opts.terms(item))) : all;
    loading.hidden = items !== null;
    opts.empty.hidden = items === null || all.length > 0;
    toolbar.hidden = all.length < opts.searchFrom && !search.input.value;
    count.textContent = filtering && all.length ? `${visible.length} of ${all.length}` : '';
    noMatch.hidden = !all.length || visible.length > 0;
    noMatch.textContent = noMatch.hidden ? '' : `No matches for "${query}".`;
    list.hidden = visible.length === 0;
    rows.sync(all, visible);
  }

  render(null);
  return {
    root,
    render,
    destroy() {
      clearTimeout(timer);
      rows.destroy();
    },
  };
}
