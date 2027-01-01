import { button, el, iconButton, segments, switchField, type SegmentItem } from '../ui/kit/elements.js';
import { icon } from '../ui/kit/icons.js';
import type { RealmSort } from './messages.js';
import type { RealmState, RealmView } from './state.js';

const SORTS: readonly SegmentItem<RealmSort>[] = [
  { id: 'recommended', label: 'Recommended' },
  { id: '', label: 'Recent' },
  { id: 'trending', label: 'Trending' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'random', label: 'Random', title: 'Click again for another random set' },
];

export interface ToolbarActions {
  typeQuery(text: string): void;
  submitQuery(): void;
  setSort(sort: RealmSort): void;
  setNsfw(on: boolean): void;
  toggleView(): void;
  toggleLinkForm(): void;
}

export interface ToolbarHandle {
  readonly root: HTMLElement;
  readonly linkButton: HTMLButtonElement;
  update(state: RealmState): void;
}

export function createToolbar(state: RealmState, actions: ToolbarActions): ToolbarHandle {
  const input = el('input', 'lr-input');
  input.type = 'search';
  input.placeholder = 'Search RisuRealm…';
  input.enterKeyHint = 'search';
  input.value = state.search;
  input.setAttribute('aria-label', 'Search RisuRealm');
  input.addEventListener('input', () => actions.typeQuery(input.value));
  input.addEventListener('keydown', event => {
    // Enter also confirms Korean and Japanese input. Safari reports that press only through the key code.
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    actions.submitQuery();
  });
  const search = el('div', 'lr-search lr-realm-search', input, iconButton('search', 'Search', () => actions.submitQuery()));
  search.setAttribute('role', 'search');

  const sorts = segments('pills', 'Sort', SORTS, sort => actions.setSort(sort));
  const nsfw = switchField('NSFW', null, state.nsfw, on => actions.setNsfw(on));
  nsfw.root.classList.add('lr-realm-nsfw');

  const view = iconButton('grid', '', () => actions.toggleView());
  const linkButton = button('Import by link', () => actions.toggleLinkForm(), { icon: 'plus' });
  linkButton.classList.add('lr-realm-link-button');
  linkButton.title = 'Import a character from its RisuRealm link or ID';
  linkButton.setAttribute('aria-label', 'Import by link');
  linkButton.setAttribute('aria-expanded', 'false');

  const root = el('header', 'lr-realm-toolbar', search, sorts.root, nsfw.root, view, linkButton);
  let shownView: RealmView | null = null;
  let shownSort: RealmSort | null = null;
  let refocusView = false;
  return {
    root,
    linkButton,
    update(next) {
      if (input.value !== next.search) input.value = next.search;
      if (shownSort !== next.sort) {
        shownSort = next.sort;
        sorts.select(next.sort);
        sorts.button(next.sort).scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      nsfw.input.checked = next.nsfw;
      if (shownView !== next.view) {
        shownView = next.view;
        const label = next.view === 'grid' ? 'Switch to default view' : 'Switch to grid view';
        view.title = label;
        view.setAttribute('aria-label', label);
        view.replaceChildren(icon(next.view === 'grid' ? 'list' : 'grid'));
      }
      // Disabling a focused button drops keyboard focus, so it is given back once the save settles.
      if (next.viewSaving && document.activeElement === view) refocusView = true;
      view.disabled = next.viewSaving;
      if (!next.viewSaving && refocusView) {
        refocusView = false;
        view.focus();
      }
    },
  };
}
