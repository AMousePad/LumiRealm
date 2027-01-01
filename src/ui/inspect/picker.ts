import type { ViewerSourceRef } from '../../types/messages.js';
import { el, iconButton } from '../kit/elements.js';
import { createSearchableSelect, type SearchableSelectItem } from '../searchable-select.js';
import { dominantScriptLang } from '../browser-translator.js';
import { setCharacterScopeLang, translateCharacterName, translateModuleName } from '../translate-orchestrator.js';
import { getTranslateEnabled } from '../translate-toggle.js';
import { parseSourceKey, plural, sourceKey, type Library } from './source.js';

export interface PickerDeps {
  readonly library: Library;
  onPick(source: ViewerSourceRef): void;
  onCurrent(): void;
  onRefresh(): void;
}

export interface PickerState {
  readonly selected: ViewerSourceRef | null;
  /** The open chat's character, or null when there is none. */
  readonly active: string | null;
  readonly unsaved: ReadonlySet<string>;
}

export interface Picker {
  readonly root: HTMLElement;
  update(state: PickerState): void;
  /** Asks for the names that have no cached translation yet. */
  translateNames(): void;
  destroy(): void;
}

interface Names { readonly label: string; readonly original: string | null; readonly alias: string | null }

function names(original: string | null, translated: string | undefined, missing: string): Names {
  const shown = getTranslateEnabled() && translated ? translated : original || missing;
  const other = translated && translated !== original ? (shown === translated ? original : translated) : null;
  return { label: shown, original: shown === translated ? other : null, alias: other };
}

export function sourceLabel(source: ViewerSourceRef, library: Library): string {
  if (source.kind === 'character') {
    const card = library.cards?.find(item => item.character_id === source.characterId);
    return names(card?.character_name ?? null, card?.translated_character_name, '(missing)').label;
  }
  const mod = library.modules?.find(item => item.id === source.moduleId);
  return names(mod?.name ?? null, mod?.translatedName, '(unnamed)').label;
}

export function createPicker(deps: PickerDeps): Picker {
  const { library } = deps;
  let shown = '';
  const select = createSearchableSelect({
    items: [],
    placeholder: 'Choose a character or module',
    searchPlaceholder: 'Search characters and modules…',
    emptyMessage: 'No matches',
    onChange(value) {
      const source = value === null ? null : parseSourceKey(value);
      if (source) deps.onPick(source);
    },
  });
  const current = iconButton('target', 'Switch to the character of the open chat', deps.onCurrent);
  const root = el('div', 'lr-inspect-source', select.root, current, iconButton('refresh', 'Load the selected source again', deps.onRefresh));

  function items(unsaved: ReadonlySet<string>): SearchableSelectItem[] {
    const item = (value: string, group: string, suffix: string, text: Names): SearchableSelectItem => {
      const secondary = [text.original, unsaved.has(value) ? 'Unsaved changes' : null].filter(Boolean).join(' · ');
      return {
        value, group, label: text.label + suffix, title: text.label + suffix,
        ...(secondary ? { secondary } : {}), ...(text.alias ? { searchTerms: [text.alias] } : {}),
      };
    };
    return [
      ...(library.cards ?? []).map(card => {
        const count = library.attached.get(card.character_id) ?? 0;
        return item(sourceKey({ kind: 'character', characterId: card.character_id }), 'Characters', count ? ` (+${plural(count, 'module')})` : '',
          names(card.character_name, card.translated_character_name, '(missing)'));
      }),
      ...(library.modules ?? []).map(mod => item(sourceKey({ kind: 'module', moduleId: mod.id }), 'Modules', '', names(mod.name, mod.translatedName, '(unnamed)'))),
    ];
  }

  return {
    root,
    update({ selected, active, unsaved }) {
      const next = items(unsaved);
      const signature = JSON.stringify(next);
      // Replacing the items resets the highlighted row of an open list.
      if (signature !== shown) { shown = signature; select.setItems(next); }
      const value = selected ? sourceKey(selected) : null;
      if (select.getValue() !== value) select.setValue(value);
      select.setDisabled(next.length === 0);
      const label = next.find(item => item.value === value)?.label;
      select.root.setAttribute('aria-label', label ? `Source: ${label}` : 'Source');
      current.hidden = active === null;
      current.disabled = !library.cards?.some(card => card.character_id === active);
    },
    translateNames() {
      if (!getTranslateEnabled()) return;
      for (const card of library.cards ?? []) {
        if (!card.character_name || card.translated_character_name) continue;
        setCharacterScopeLang(card.character_id, dominantScriptLang([card.character_name]));
        void translateCharacterName(card.character_id, card.character_name);
      }
      for (const mod of library.modules ?? []) if (mod.name && !mod.translatedName) void translateModuleName(mod.id, mod.name);
    },
    destroy() { select.destroy(); },
  };
}
