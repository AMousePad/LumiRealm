import type { WorldInfoEntryView } from './world-info-entry.js';

const COMMENT_MACROS = /\{\{\/\/(.+?)\}\}|\{\{comment:(.+?)\}\}/g;

export interface KeyQuery {
  readonly keys: readonly string[];
  /** Every scanned text must contain every key. */
  readonly all?: boolean;
  readonly negative?: boolean;
}

/** `forced` is Risu's forceState: it replaces the result of keys and probability. */
export interface ActivatableEntry extends WorldInfoEntryView {
  readonly forced?: boolean;
  /** Extra searches that narrow the main keys. */
  readonly queries?: readonly KeyQuery[];
}

interface LiteralMode {
  readonly caseSensitive: boolean;
  readonly wholeWords: boolean;
  /** Keys by their first two characters, so a text is read once for any number of entries. */
  readonly byPrefix: Map<number, string[]>;
  readonly single: Set<string>;
}

interface PreparedQuery {
  readonly literals: readonly string[];
  readonly patterns: readonly RegExp[] | null;
  readonly patternHits: Map<ScannedText, boolean>;
  readonly all: boolean;
  readonly negative: boolean;
}

interface PreparedEntry {
  readonly entry: ActivatableEntry;
  readonly mode: LiteralMode;
  readonly primary: PreparedQuery;
  readonly secondary: readonly PreparedQuery[];
  readonly queries: readonly PreparedQuery[];
}

const prefixOf = (text: string, at: number) => (text.charCodeAt(at) << 16) | text.charCodeAt(at + 1);

function regexOf(key: string, caseSensitive: boolean): RegExp | null {
  const literal = /^\/([\s\S]*)\/([a-z]*)$/.exec(key);
  try {
    return literal ? new RegExp(literal[1]!, literal[2]) : new RegExp(key, caseSensitive ? '' : 'i');
  } catch {
    return null;
  }
}

/** One chat message or activated entry, with the keys found in it. */
class ScannedText {
  private readonly found = new Map<LiteralMode, Set<string>>();

  constructor(readonly raw: string) {}

  keys(mode: LiteralMode): ReadonlySet<string> {
    let found = this.found.get(mode);
    if (!found) this.found.set(mode, found = this.scan(mode));
    return found;
  }

  private scan(mode: LiteralMode): Set<string> {
    const text = (mode.caseSensitive ? this.raw : this.raw.toLocaleLowerCase()).replace(COMMENT_MACROS, '');
    if (mode.wholeWords) return new Set(text.split(' '));
    const packed = text.replace(/ /g, '');
    const found = new Set<string>();
    for (const key of mode.single) if (packed.includes(key)) found.add(key);
    if (mode.byPrefix.size === 0) return found;
    for (let at = 0; at < packed.length - 1; at++) {
      const candidates = mode.byPrefix.get(prefixOf(packed, at));
      if (candidates) for (const key of candidates) if (packed.startsWith(key, at)) found.add(key);
    }
    return found;
  }
}

/** Texts visible to one entry. Recursive ones are merged because most queries only ask whether a key occurs anywhere. */
class RecursiveTexts {
  readonly texts: ScannedText[] = [];
  private readonly merged = new Map<LiteralMode, { upTo: number; keys: Set<string> }>();

  has(mode: LiteralMode, key: string): boolean {
    let merged = this.merged.get(mode);
    if (!merged) this.merged.set(mode, merged = { upTo: 0, keys: new Set() });
    while (merged.upTo < this.texts.length) for (const found of this.texts[merged.upTo++]!.keys(mode)) merged.keys.add(found);
    return merged.keys.has(key);
  }
}

const NO_RECURSION = new RecursiveTexts();

export interface LoreMatcherInput {
  /** In Risu's source order, because an exclusion only sees entries activated before it. */
  readonly entries: readonly ActivatableEntry[];
  /** Entries held active by a latched decorator. */
  readonly forcedIds: ReadonlySet<string>;
  readonly maxRecursionPasses: number;
  readonly scanWindow: (entry: WorldInfoEntryView) => readonly string[];
  readonly contentOf: (entry: WorldInfoEntryView) => string;
  readonly random?: () => number;
}

export interface LoreActivity {
  isActive(id: string): boolean;
  /** Index of the first extra search an entry fails against everything that was activated, or -1. */
  failedQuery(id: string): number;
}

/** Decides activation like Risu's loadLoreBookV3Prompt. */
export function createLoreMatcher(input: LoreMatcherInput) {
  const { forcedIds, maxRecursionPasses, scanWindow, contentOf, random = Math.random } = input;
  const modes: LiteralMode[] = [];
  const scanned = new Map<string, ScannedText>();
  const textOf = (raw: string): ScannedText => {
    let text = scanned.get(raw);
    if (!text) scanned.set(raw, text = new ScannedText(raw));
    return text;
  };
  const prepared = new Map<string, PreparedEntry>();
  for (const entry of input.entries) prepared.set(entry.id, prepare(entry));

  function modeOf(entry: WorldInfoEntryView): LiteralMode {
    const caseSensitive = entry.case_sensitive === true;
    const wholeWords = entry.match_whole_words === true;
    let mode = modes.find(value => value.caseSensitive === caseSensitive && value.wholeWords === wholeWords);
    if (!mode) modes.push(mode = { caseSensitive, wholeWords, byPrefix: new Map(), single: new Set() });
    return mode;
  }

  function prepareQuery(keys: readonly string[], entry: WorldInfoEntryView, mode: LiteralMode, query: Partial<KeyQuery> = {}): PreparedQuery {
    const base = { all: query.all === true, negative: query.negative === true, patternHits: new Map() };
    const wanted = keys.map(key => key.trim()).filter(key => key.length > 0);
    if (entry.use_regex) {
      return { ...base, literals: [], patterns: wanted.flatMap(key => regexOf(key, mode.caseSensitive) ?? []) };
    }
    const literals = wanted.map(key => {
      const folded = mode.caseSensitive ? key : key.toLocaleLowerCase();
      return mode.wholeWords ? folded : folded.replace(/ /g, '');
    });
    if (!mode.wholeWords) for (const key of literals) {
      if (key.length === 1) { mode.single.add(key); continue; }
      const prefix = prefixOf(key, 0);
      const bucket = mode.byPrefix.get(prefix);
      if (!bucket) mode.byPrefix.set(prefix, [key]);
      else if (!bucket.includes(key)) bucket.push(key);
    }
    return { ...base, literals, patterns: null };
  }

  function prepare(entry: ActivatableEntry): PreparedEntry {
    const mode = modeOf(entry);
    const secondary = entry.selective ? entry.keysecondary.filter(key => key.trim()) : [];
    const anyOf = entry.selective_logic === 2;
    return {
      entry, mode, primary: prepareQuery(entry.key, entry, mode),
      secondary: secondary.length === 0 ? []
        : anyOf ? [prepareQuery(secondary, entry, mode)] : secondary.map(key => prepareQuery([key], entry, mode)),
      queries: (entry.queries ?? []).map(query => prepareQuery(query.keys, entry, mode, query)),
    };
  }

  function matches(query: PreparedQuery, mode: LiteralMode, window: readonly ScannedText[], recursive: RecursiveTexts): boolean {
    const { patterns, literals } = query;
    if (patterns) {
      const hit = (text: ScannedText) => {
        let found = query.patternHits.get(text);
        if (found === undefined) {
          found = patterns.some(pattern => { pattern.lastIndex = 0; return pattern.test(text.raw); });
          query.patternHits.set(text, found);
        }
        return found;
      };
      return window.some(hit) || recursive.texts.some(hit);
    }
    if (literals.length === 0) return false;
    if (query.all) {
      const full = (text: ScannedText) => literals.every(key => text.keys(mode).has(key));
      return window.every(full) && recursive.texts.every(full);
    }
    return literals.some(key => window.some(text => text.keys(mode).has(key)) || recursive.has(mode, key));
  }

  const windowOf = (entry: WorldInfoEntryView) => scanWindow(entry).map(textOf);
  const failedQuery = ({ queries, mode }: PreparedEntry, window: readonly ScannedText[], recursive: RecursiveTexts) =>
    queries.findIndex(query => matches(query, mode, window, recursive) === query.negative);

  function secondaryAllows({ entry, secondary, mode }: PreparedEntry, window: readonly ScannedText[], recursive: RecursiveTexts): boolean {
    if (secondary.length === 0) return true;
    const hit = (query: PreparedQuery) => matches(query, mode, window, recursive);
    if (entry.selective_logic === 1) return !secondary.some(hit);
    if (entry.selective_logic === 3) return !secondary.every(hit);
    return secondary.every(hit);
  }

  function evaluate(roll: boolean): LoreActivity {
    const active = new Set<string>();
    const recursive = new RecursiveTexts();
    const visible = (entry: WorldInfoEntryView) => entry.exclude_recursion ? NO_RECURSION : recursive;
    let pending = [...prepared.values()].filter(({ entry }) => forcedIds.has(entry.id) || entry.forced === true
      || (entry.forced !== false && (entry.constant === true || entry.key.some(key => key.trim()))
        && (!roll || !entry.use_probability || (entry.probability ?? 100) >= 100 || random() * 100 < entry.probability!)));
    const windows = new Map<PreparedEntry, readonly ScannedText[]>();
    for (let pass = 0; pass <= maxRecursionPasses; pass++) {
      const before = recursive.texts.length;
      pending = pending.filter(item => {
        const { entry, mode, primary } = item;
        if (!forcedIds.has(entry.id) && entry.forced !== true && entry.constant !== true) {
          let window = windows.get(item);
          if (!window) windows.set(item, window = windowOf(entry));
          const more = visible(entry);
          if (!matches(primary, mode, window, more) || !secondaryAllows(item, window, more) || failedQuery(item, window, more) >= 0) return true;
        }
        active.add(entry.id);
        if (maxRecursionPasses > 0 && !entry.prevent_recursion) recursive.texts.push(textOf(contentOf(entry)));
        return false;
      });
      if (recursive.texts.length === before) break;
    }
    return {
      isActive: id => active.has(id),
      failedQuery: id => {
        const item = prepared.get(id);
        return item ? failedQuery(item, windowOf(item.entry), visible(item.entry)) : -1;
      },
    };
  }

  const rolls = input.entries.some(entry => entry.use_probability === true && (entry.probability ?? 100) < 100);
  let certain: LoreActivity | undefined;
  let rolled: LoreActivity | undefined;
  return {
    /** For entries whose probability the host rolls itself. */
    beforeProbability: (): LoreActivity => certain ??= evaluate(false),
    final: (): LoreActivity => rolled ??= rolls ? evaluate(true) : (certain ??= evaluate(false)),
    mentionsKeys(id: string, texts: readonly string[]): boolean {
      const item = prepared.get(id);
      return item !== undefined && [item.primary, ...item.secondary].some(query => matches(query, item.mode, texts.map(textOf), NO_RECURSION));
    },

  };
}
