import { el, iconButton } from '../ui/kit/elements.js';
import { pagingLocked, type RealmState } from './state.js';

const INVALID = 'Enter a whole page number of 1 or greater.';

export interface PagerHandle {
  readonly root: HTMLElement;
  update(state: RealmState, searchStarted: boolean): void;
}

export function createPager(onPage: (page: number) => void, step: (by: 1 | -1) => void, focusRoot: () => void): PagerHandle {
  const previous = iconButton('chevron', 'Previous page', () => step(-1), 'lr-realm-previous');
  const next = iconButton('chevron', 'Next page', () => step(1));
  const input = el('input', 'lr-realm-page');
  input.type = 'number';
  input.min = '1';
  input.max = String(Number.MAX_SAFE_INTEGER);
  input.step = '1';
  input.inputMode = 'numeric';
  input.enterKeyHint = 'go';
  input.title = 'Page number (press Enter to go)';
  input.setAttribute('aria-label', 'Page number');
  input.addEventListener('input', () => input.setCustomValidity(''));
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const page = Number(input.value);
    if (!Number.isSafeInteger(page) || page < 1) {
      input.setCustomValidity(INVALID);
      input.reportValidity();
      return;
    }
    onPage(page - 1);
  });
  const root = el('nav', 'lr-realm-pager', previous, input, next);
  root.setAttribute('aria-label', 'Result pages');
  return {
    root,
    update(state, searchStarted) {
      const locked = pagingLocked(state);
      previous.disabled = locked || state.page === 0;
      next.disabled = locked || !state.cards?.length;
      input.disabled = locked;
      if ([previous, next, input].some(node => node.disabled && node === document.activeElement)) focusRoot();
      if (!searchStarted && document.activeElement === input) return;
      input.value = String(state.page + 1);
      input.setCustomValidity('');
    },
  };
}
