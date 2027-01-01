import type { CardSummary, ModuleSummary } from '../../types/messages.js';
import { dominantScriptLang } from '../browser-translator.js';
import type { SearchableSelectItem } from '../searchable-select.js';
import { setCharacterScopeLang, translateCharacterName } from '../translate-orchestrator.js';
import { getTranslateEnabled } from '../translate-toggle.js';

export function cardOriginalName(card: CardSummary): string {
  return card.character_name ?? '(character missing)';
}

export function cardName(card: CardSummary): string {
  return (getTranslateEnabled() && card.translated_character_name) || cardOriginalName(card);
}

export function moduleName(mod: { readonly name: string; readonly translatedName?: string }): string {
  return (getTranslateEnabled() && mod.translatedName) || mod.name;
}

interface Painted {
  original: string;
  translated?: string;
}
const painted = new WeakMap<Node, Painted>();

/** Shows the cached translation or the original, then swaps in a fresh translation if `node` still shows this text. */
export function paintTranslated(
  node: Node, original: string, cached: string | undefined,
  translate: (text: string) => Promise<string>, show: (text: string) => void,
): void {
  if (!getTranslateEnabled()) {
    painted.delete(node);
    show(original);
    return;
  }
  const last = painted.get(node);
  const known = cached || (last?.original === original ? last.translated : undefined);
  const state: Painted = { original, ...(known ? { translated: known } : {}) };
  painted.set(node, state);
  show(known ?? original);
  if (known || !original) return;
  void translate(original).then(translated => {
    if (!translated || translated === original || painted.get(node)?.original !== original) return;
    painted.set(node, { original, translated });
    show(translated);
  });
}

export function paintCardName(node: HTMLElement, card: CardSummary): void {
  const original = cardOriginalName(card);
  const show = (text: string): void => {
    node.textContent = text;
    node.title = text === original ? '' : original;
  };
  if (card.character_name === null) { show(original); return; }
  paintTranslated(node, original, card.translated_character_name, text => {
    setCharacterScopeLang(card.character_id, dominantScriptLang([text]));
    return translateCharacterName(card.character_id, text);
  }, show);
}

function pickerItem(value: string, name: string, translated: string | undefined, fallback: string): SearchableSelectItem {
  const showTranslated = getTranslateEnabled() && !!translated;
  const label = (showTranslated ? translated : name) || fallback;
  const searchTerms = [name, translated ?? ''].filter(term => term && term !== label);
  return {
    value, label,
    ...(showTranslated && name && translated !== name ? { secondary: name } : {}),
    ...(searchTerms.length ? { searchTerms } : {}),
  };
}

/** Newest first, so a module that was just imported is at the top. */
export function moduleItems(modules: readonly ModuleSummary[]): SearchableSelectItem[] {
  return [...modules].sort((a, b) => b.uploaded_at - a.uploaded_at)
    .map(mod => pickerItem(mod.id, mod.name, mod.translatedName, mod.id));
}

export function cardItem(card: CardSummary): SearchableSelectItem {
  return pickerItem(card.character_id, card.character_name ?? '', card.translated_character_name, card.character_id);
}

export function matches(query: string, ...terms: readonly (string | null | undefined)[]): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return !needle || terms.some(term => term?.toLocaleLowerCase().includes(needle));
}

const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['year', 31_536_000_000], ['month', 2_592_000_000], ['week', 604_800_000], ['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000],
];
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export function timeAgo(timestamp: number): string {
  const elapsed = Date.now() - timestamp;
  const unit = UNITS.find(([, ms]) => elapsed >= ms);
  return unit ? relative.format(-Math.floor(elapsed / unit[1]), unit[0]) : 'just now';
}
