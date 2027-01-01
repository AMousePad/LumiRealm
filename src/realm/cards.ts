import { el } from '../ui/kit/elements.js';
import { icon } from '../ui/kit/icons.js';
import { realmResourceUrl, type RealmCard } from './messages.js';

/** Descriptions are either plain text or a JSON object keyed by language. */
export function descriptionText(raw: string | undefined): string {
  const text = (raw ?? '').trim();
  if (!text.startsWith('{') || !text.endsWith('}')) return text;
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { return text; }
  const language = (navigator.language ?? '').slice(0, 2);
  for (const value of [parsed[language], parsed['en'], parsed['xx'], ...Object.values(parsed)]) {
    if (typeof value === 'string' && value) return value;
  }
  return text;
}

export const cardName = (card: RealmCard): string => card.name || '(unnamed)';

export function cardFacts(card: RealmCard): string[] {
  const facts = [`↓ ${card.download || 0}`];
  if (card.hasLore) facts.push('Lorebook');
  if (card.hasEmotion) facts.push('Emotion');
  if (card.hasAsset) facts.push('Assets');
  return facts;
}

export function coverImage(card: RealmCard, className: string, onError: (image: HTMLImageElement) => void): HTMLImageElement {
  const image = el('img', className);
  image.alt = cardName(card);
  image.loading = 'lazy';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => onError(image), { once: true });
  image.src = realmResourceUrl(card.img);
  return image;
}

function emptyCover(): HTMLSpanElement {
  const node = el('span', 'lr-realm-cover lr-realm-cover-empty', icon('person'));
  node.dataset['cover'] = 'empty';
  return node;
}

let nextId = 0;

function tagRow(tags: readonly string[]): HTMLSpanElement {
  const track = el('span', 'lr-realm-tags-track', ...tags.map(tag => el('span', 'lr-realm-tag', tag)));
  const row = el('span', 'lr-realm-tags', track);
  row.addEventListener('pointerenter', () => {
    const hidden = Math.max(0, row.scrollWidth - row.clientWidth - row.scrollLeft);
    track.style.setProperty('--shift', `${-hidden}px`);
    track.style.setProperty('--duration', `${Math.max(2, hidden / 30)}s`);
  });
  return row;
}

export function createCard(card: RealmCard, onOpen: () => void): HTMLButtonElement {
  const id = `lr-realm-card-${nextId++}`;
  const name = el('strong', 'lr-realm-name', cardName(card));
  name.id = `${id}-name`;
  const desc = el('span', 'lr-realm-desc', descriptionText(card.desc));
  desc.id = `${id}-desc`;
  const facts = cardFacts(card).join(' · ');
  const stats = el('span', 'lr-realm-stats', facts);
  stats.id = `${id}-stats`;
  stats.title = facts;
  const tags = card.tags ?? [];
  const node = el('button', 'lr-realm-card',
    card.img ? coverImage(card, 'lr-realm-cover', image => image.replaceWith(emptyCover())) : emptyCover(),
    el('span', 'lr-realm-copy', name, desc, el('span', 'lr-realm-foot', stats, tags.length ? tagRow(tags) : null)));
  node.type = 'button';
  node.dataset['cardId'] = card.id;
  node.setAttribute('aria-labelledby', name.id);
  node.setAttribute('aria-describedby', `${desc.id} ${stats.id}`);
  node.addEventListener('click', onOpen);
  return node;
}
