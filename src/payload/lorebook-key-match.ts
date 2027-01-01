import type { WorldInfoEntryView } from './world-info-entry.js';

const COMMENT_MACROS = /\{\{\/\/(.+?)\}\}|\{\{comment:(.+?)\}\}/g;

function regexOf(key: string, caseSensitive: boolean): RegExp | null {
  const literal = /^\/([\s\S]*)\/([a-z]*)$/.exec(key);
  try {
    return literal ? new RegExp(literal[1]!, literal[2]) : new RegExp(key, caseSensitive ? '' : 'i');
  } catch {
    return null;
  }
}

/** Risu's searchMatch for one query: true when any key occurs in any scanned text. */
function matchesAnyKey(texts: readonly string[], keys: readonly string[], entry: WorldInfoEntryView): boolean {
  const wanted = keys.map(key => key.trim()).filter(key => key.length > 0);
  if (entry.use_regex) {
    const patterns = wanted.map(key => regexOf(key, entry.case_sensitive === true));
    return texts.some(text => patterns.some(pattern => {
      if (!pattern) return false;
      pattern.lastIndex = 0;
      return pattern.test(text);
    }));
  }
  const fold = (text: string) => entry.case_sensitive ? text : text.toLocaleLowerCase();
  return texts.some(raw => {
    const text = fold(raw).replace(COMMENT_MACROS, '');
    if (entry.match_whole_words) {
      const words = text.split(' ');
      return wanted.some(key => words.includes(fold(key)));
    }
    const packed = text.replace(/ /g, '');
    return wanted.some(key => packed.includes(fold(key).replace(/ /g, '')));
  });
}

function secondaryKeysPass(texts: readonly string[], entry: WorldInfoEntryView): boolean {
  if (!entry.selective || !entry.keysecondary.some(key => key.trim())) return true;
  const hits = () => entry.keysecondary.filter(key => matchesAnyKey(texts, [key], entry)).length;
  switch (entry.selective_logic) {
    case 1: return hits() === 0;
    case 3: return hits() < entry.keysecondary.length;
    default: return matchesAnyKey(texts, entry.keysecondary, entry);
  }
}

/** `forced` is Risu's forceState: it replaces the result of keys and probability. */
export interface ActivatableEntry extends WorldInfoEntryView {
  readonly forced?: boolean;
}

export interface EntryActivityInput {
  /** Entries that passed their decorator gates. */
  readonly entries: () => readonly ActivatableEntry[];
  /** Entries held active by a latched decorator. */
  readonly forcedIds: ReadonlySet<string>;
  readonly maxRecursionPasses: number;
  readonly scanWindow: (entry: WorldInfoEntryView) => readonly string[];
  readonly contentOf: (entry: WorldInfoEntryView) => string;
  readonly random?: () => number;
}

/** Decides activation like Risu's loadLoreBookV3Prompt. Evaluated on first use, because most prompts have no entry that needs it. */
export function createEntryActivity(input: EntryActivityInput): (entry: WorldInfoEntryView) => boolean {
  const { forcedIds, maxRecursionPasses, scanWindow, contentOf, random = Math.random } = input;
  let activeIds: Set<string> | undefined;

  function evaluate(): Set<string> {
    const entries = input.entries();
    const active = new Set([...forcedIds, ...entries.filter(entry => entry.forced === true).map(entry => entry.id)]);
    const pending = entries.filter(entry => !active.has(entry.id) && entry.forced !== false
      && (entry.constant === true || entry.key.some(key => key.trim()))
      && (!entry.use_probability || (entry.probability ?? 100) >= 100 || random() * 100 < entry.probability!));
    const recursiveText: string[] = entries.filter(entry => active.has(entry.id) && !entry.prevent_recursion).map(contentOf);
    for (let pass = 0; pass <= maxRecursionPasses; pass++) {
      const found = pending.filter(entry => {
        if (active.has(entry.id)) return false;
        if (entry.constant === true) return true;
        const texts = entry.exclude_recursion || maxRecursionPasses === 0 ? scanWindow(entry) : [...scanWindow(entry), ...recursiveText];
        return matchesAnyKey(texts, entry.key, entry) && secondaryKeysPass(texts, entry);
      });
      if (found.length === 0) break;
      for (const entry of found) {
        active.add(entry.id);
        if (!entry.prevent_recursion) recursiveText.push(contentOf(entry));
      }
    }
    return active;
  }

  return entry => (activeIds ??= evaluate()).has(entry.id);
}
