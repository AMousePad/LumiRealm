import { button, el, emptyState, notice } from '../ui/kit/elements.js';
import { createCard } from './cards.js';
import { createLinkForm } from './link-form.js';
import type { RealmCard } from './messages.js';
import { sanitizeHtml } from './markdown.js';
import { createPager } from './pager.js';
import type { RealmState } from './state.js';
import { createToolbar, type ToolbarActions } from './toolbar.js';

const SKELETON_CARDS = 12;

export interface BrowserActions extends Omit<ToolbarActions, 'toggleLinkForm'> {
  goToPage(page: number): void;
  step(by: 1 | -1): void;
  retry(): void;
  dismissViewError(): void;
  openCard(card: RealmCard): void;
  importLink(id: string): string | null;
  /** Takes over focus from a control that is about to go away. */
  focusRoot(): void;
}

export interface BrowserHandle {
  readonly root: HTMLElement;
  update(state: RealmState, change?: 'search' | 'results'): void;
  /** Returns false when the form was not open. */
  closeLinkForm(): boolean;
  setCovered(covered: boolean): void;
  focusCard(id: string): boolean;
}

/** Search, results and paging. Nodes persist for the life of the modal, and cards are rebuilt only for a new result list. */
export function createBrowser(state: RealmState, actions: BrowserActions): BrowserHandle {
  let form: ReturnType<typeof createLinkForm> | null = null;
  const toolbar = createToolbar(state, {
    ...actions,
    toggleLinkForm: () => { if (!closeLinkForm()) openLinkForm(); },
  });
  const formSlot = el('div', 'lr-realm-form-slot');
  const status = el('div', 'lr-realm-status');
  status.setAttribute('role', 'status');
  const grid = el('div', 'lr-realm-grid');
  const banner = el('div', 'lr-realm-banner');
  banner.hidden = true;
  const results = el('div', 'lr-realm-results', banner, grid);
  const pager = createPager(page => actions.goToPage(page), by => actions.step(by), () => actions.focusRoot());
  const root = el('div', 'lr-realm-browser', toolbar.root, formSlot, status, results, pager.root);
  let shownStatus = '';
  let shownBanner = '';

  function openLinkForm(): void {
    form = createLinkForm(id => actions.importLink(id), () => closeLinkForm());
    formSlot.append(form.root);
    toolbar.linkButton.setAttribute('aria-expanded', 'true');
    form.focus();
  }

  function closeLinkForm(): boolean {
    if (!form) return false;
    const focused = form.root.contains(document.activeElement);
    formSlot.replaceChildren();
    form = null;
    toolbar.linkButton.setAttribute('aria-expanded', 'false');
    if (focused) toolbar.linkButton.focus();
    return true;
  }

  function statusContent(next: RealmState): HTMLElement[] {
    if (next.loading) return [el('div', 'lr-realm-loading lr-busy', 'Loading…')];
    if (next.error !== null) {
      const text = /[.!?]$/.test(next.error) ? next.error : `${next.error}.`;
      return [notice(`${text}${next.cards?.length ? ' Previous results are still shown.' : ''}`, {
        tone: 'bad', title: 'Could not load characters',
        actions: [button('Try again', () => actions.retry(), { small: true, icon: 'refresh' })],
      })];
    }
    const nodes: HTMLElement[] = [];
    if (next.viewError !== null) nodes.push(notice(next.viewError, { tone: 'warn', onDismiss: () => actions.dismissViewError() }));
    if (next.cards?.length === 0) {
      nodes.push(emptyState('search', 'No characters found.', next.page > 0
        ? 'There is nothing on this page. Go back a page.'
        : next.search.trim() ? 'Try fewer or different words, or another sort.' : 'Try another sort.'));
    }
    return nodes;
  }

  function updateStatus(next: RealmState): void {
    const key = JSON.stringify([next.loading, next.error, next.viewError, next.cards?.length === 0 ? [next.page, next.search] : !!next.cards]);
    if (key === shownStatus) return;
    shownStatus = key;
    const nodes = statusContent(next);
    // The region itself announces, so the notices inside must not announce again.
    for (const node of nodes) node.removeAttribute('role');
    const focused = status.contains(document.activeElement);
    status.replaceChildren(...nodes);
    if (focused) actions.focusRoot();
  }

  return {
    root,
    closeLinkForm,
    setCovered(covered) { root.toggleAttribute('inert', covered); },
    focusCard(id) {
      const node = Array.from(grid.children).find(child => (child as HTMLElement).dataset['cardId'] === id);
      (node as HTMLElement | undefined)?.focus({ preventScroll: true });
      return node !== undefined;
    },
    update(next, change) {
      toolbar.update(next);
      pager.update(next, change === 'search');
      updateStatus(next);
      if (next.banner !== shownBanner) {
        shownBanner = next.banner;
        banner.replaceChildren(sanitizeHtml(next.banner));
        banner.hidden = false;
      }
      grid.dataset['view'] = next.view;
      grid.setAttribute('aria-busy', String(next.loading));
      grid.toggleAttribute('inert', next.loading);
      if (change === 'results') {
        grid.replaceChildren(...(next.cards ?? []).map(card => createCard(card, () => actions.openCard(card))));
        results.scrollTop = 0;
      }
      if (!next.cards?.length) {
        if (!next.loading) grid.replaceChildren();
        else if (!grid.childElementCount) grid.append(...Array.from({ length: SKELETON_CARDS }, () => el('div', 'lr-realm-skeleton')));
      }
    },
  };
}
