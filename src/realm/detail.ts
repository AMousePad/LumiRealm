import { button, el } from '../ui/kit/elements.js';
import { setButtonBusy } from '../ui/busy.js';
import { cardFacts, cardName, coverImage, descriptionText } from './cards.js';
import { renderDescription } from './markdown.js';
import type { RealmCard } from './messages.js';

export interface DetailState {
  readonly downloading: boolean;
  /** Label of another feature's running task, or null. */
  readonly waitingFor: string | null;
}

export interface DetailHandle {
  readonly root: HTMLElement;
  readonly card: RealmCard;
  focus(): void;
  update(state: DetailState): void;
}

export function createDetail(card: RealmCard, actions: { back(): void; share(): void; import(): void }): DetailHandle {
  const facts = cardFacts(card);
  if (card.viewScreen && card.viewScreen !== 'none') facts.push(`view: ${card.viewScreen}`);
  const title = el('h3', 'lr-realm-title', cardName(card));
  const description = el('div', 'lr-prose');
  description.append(renderDescription(descriptionText(card.desc)));
  const back = button('Back', actions.back, { variant: 'quiet', icon: 'chevron', title: 'Back to results' });
  back.classList.add('lr-realm-back');
  const importButton = button('Import to Lumiverse', actions.import, { variant: 'primary', icon: 'download' });
  const hint = el('p', 'lr-muted lr-realm-hint');
  hint.setAttribute('role', 'status');
  const cover = card.img ? el('div', 'lr-realm-detail-cover') : null;
  cover?.append(coverImage(card, '', () => cover.remove()));
  const tags = card.tags ?? [];
  const scroller = el('div', 'lr-realm-detail-scroll',
    el('div', 'lr-realm-detail-page', cover,
      el('div', 'lr-realm-detail-copy',
        el('div', 'lr-realm-detail-head', title, card.authorname ? el('p', 'lr-realm-author', `by ${card.authorname}`) : null),
        el('p', 'lr-muted', facts.join(' · ')),
        tags.length ? el('div', 'lr-realm-detail-tags', ...tags.map(tag => el('span', 'lr-realm-tag', tag))) : null,
        card.license ? el('p', 'lr-muted', `License: ${card.license}`) : null,
        description.childNodes.length ? description : null)));
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', 'Character details');
  const root = el('section', 'lr-realm-detail',
    el('header', 'lr-realm-detail-bar', back), scroller,
    el('footer', 'lr-realm-detail-actions', hint, button('Copy share link', actions.share, { icon: 'copy' }), importButton));
  root.setAttribute('aria-label', cardName(card));
  let refocusImport = false;
  return {
    root,
    card,
    focus: () => back.focus({ preventScroll: true }),
    update({ downloading, waitingFor }) {
      setButtonBusy(importButton, downloading ? 'Downloading…' : 'Import to Lumiverse', downloading, downloading || waitingFor !== null);
      // The busy lock can outlast a failed download, so focus waits until the button works again.
      if (downloading) refocusImport = true;
      else if (refocusImport && waitingFor === null) {
        refocusImport = false;
        if (document.activeElement === document.body) importButton.focus({ preventScroll: true });
      }
      const text = waitingFor !== null && !downloading ? `Waiting for ${waitingFor} to finish.` : '';
      if (hint.textContent !== text) hint.textContent = text;
    },
  };
}
