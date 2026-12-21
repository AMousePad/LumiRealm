// Lorebook decorator parser + Tier-1 Lumi-field mapping.
// Tier 1 maps directly to a LumiWorldBookEntry field. Tier 2/3 (gates that
// need per-prompt evaluation and the inject_* family) are stashed on
// extensions._risu_decorators for a future runtime intercept.

import type { LumiWorldBookEntry } from "../lumiverse/types.js";

/** A single parsed decorator line. */
export interface ParsedDecorator {
  /** Decorator name with prefix stripped. Risu matches case-sensitive. */
  readonly name: string;
  /** Comma-split args after first whitespace, trimmed, empty filtered. */
  readonly args: readonly string[];
  /** True for @@@<name> fallback form (fires only on prior suspend). */
  readonly isFallback: boolean;
  /** Original line index for diagnostics. */
  readonly lineIndex: number;
}

/** Output of `parseDecorators`. */
export interface DecoratorParseResult {
  /** Decorators in source order, before @@@ suspension is resolved. */
  readonly decorators: readonly ParsedDecorator[];
  /** Remainder of entry content from first non-@@ line, trimmed. */
  readonly remainingContent: string;
}

/**
 * Pure parser. Splits on newline, trims each line, rewrites `@@@end` to
 * `@@end`. @@-prefixed lines are decorators (name up to first space, args
 * comma-split after). First non-@@ line ends the decorator block; rest is
 * content. Caller filters @@@ fallbacks based on which decorators suspended.
 */
export function parseDecorators(content: string): DecoratorParseResult {
  const lines = content.trim().split("\n");
  const decorators: ParsedDecorator[] = [];
  // Keep every @@@ line at parse time, marked isFallback. Caller decides
  // which fired based on which prior decorators suspended.
  for (let i = 0; i < lines.length; i++) {
    let line = (lines[i] ?? "").trim();
    if (line === "@@@end") line = "@@end";
    if (!line.startsWith("@@")) {
      // First non-decorator line, content cutoff.
      const rest = lines.slice(i).join("\n").trim();
      return { decorators, remainingContent: rest };
    }
    const isFallback = line.startsWith("@@@");
    const prefixLen = isFallback ? 3 : 2;
    let spaceIdx = line.indexOf(" ");
    if (spaceIdx === -1) spaceIdx = line.length;
    const name = line.slice(prefixLen, spaceIdx);
    if (name === "") continue; // @@/@@@ with no name silently dropped.
    const argString = line.slice(spaceIdx);
    const args = argString
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    decorators.push({ name, args, isFallback, lineIndex: i });
  }
  // All lines were decorators (or blank).
  return { decorators, remainingContent: "" };
}


// Round-trips a parsed decorator back to its `@@<name> arg, arg` line form.
// Used by mapLoreBookEntryWithStats to keep Tier 2/3 decorators inline in
// content while stripping Tier 1 ones that already have native Lumi fields.
export function serializeDecorator(d: ParsedDecorator): string {
  const prefix = d.isFallback ? "@@@" : "@@";
  if (d.args.length === 0) return `${prefix}${d.name}`;
  return `${prefix}${d.name} ${d.args.join(", ")}`;
}

// Tier-1 decorator names map directly to a Lumi entry field. Everything else
// stays inline in content for the runtime worldInfoInterceptor to re-parse.
const TIER1_DECORATOR_NAMES: ReadonlySet<string> = new Set([
  "position",
  "depth",
  "reverse_depth",
  "role",
  "scan_depth",
  "priority",
  "probability",
  "ignore_on_max_context",
  "additional_keys",
  "match_full_word",
  "match_partial_word",
  "unrecursive",
  "recursive",
  "no_recursive_search",
  "activate",
  "dont_activate",
  "end",
]);

/** Tier 1 decorators recognised but not applied (bad arg shape, etc.). */
export interface DroppedDecorator {
  readonly decorator: ParsedDecorator;
  readonly reason: string;
}

/** Outcome of applying decorators to a draft entry. */
export interface ApplyDecoratorsResult {
  /** Field-by-field mutations. Merge via {...entry, ...patch}. */
  readonly patch: Partial<LumiWorldBookEntry>;
  readonly applied: readonly ParsedDecorator[];
  /** Tier 2/3 preserved on extensions._risu_decorators. */
  readonly stashed: readonly ParsedDecorator[];
  /** Tier 1 recognised but not applied. */
  readonly dropped: readonly DroppedDecorator[];
}

interface MutableState {
  position?: number;
  depth?: number;
  role?: string;
  scan_depth?: number | null;
  priority?: number;
  probabilities: number[];
  match_whole_words?: boolean;
  /** prevent_recursion: this entry's content does not feed subsequent recursion passes. */
  prevent_recursion?: boolean;
  /** exclude_recursion: this entry only activates on pass 0, never from recursion content. */
  exclude_recursion?: boolean;
  constant?: boolean;
  disabled?: boolean;
  additionalKeyGroups: string[][];
  reverse_depth_seen: boolean;
}

export interface DecoratorRecord {
  readonly name: string;
  readonly args: readonly string[];
  readonly isFallback?: boolean;
  readonly fallback?: boolean;
}

// The return value of each loadLoreBookV3Prompt handler controls whether the next @@@ runs.
export function resolveLoreDecorators<T extends DecoratorRecord>(lines: readonly T[]) {
  let position = "";
  let depth = 0;
  let role: "system" | "assistant" | "user" = "system";
  const active: T[] = [];
  let suspended = false;

  function visit({ name, args }: T): false | void {
    switch (name) {
      case "end":
        position = "depth";
        depth = 0;
        return;
      case "activate_only_after":
      case "activate_only_every":
      case "is_greeting":
        return Number.isNaN(parseInt(args[0] as string)) ? false : undefined;
      case "keep_activate_after_match":
      case "dont_activate_after_match":
      case "instruct_depth":
      case "reverse_instruct_depth":
      case "instruct_scan_depth":
      case "is_user_icon":
        return false;
      case "depth":
      case "reverse_depth": {
        const parsed = parseInt(args[0] as string);
        if (Number.isNaN(parsed)) return false;
        depth = parsed;
        position = name;
        return;
      }
      case "role":
        if (
          args[0] === "user" ||
          args[0] === "assistant" ||
          args[0] === "system"
        ) {
          role = args[0];
          return;
        }
        return false;
      case "position": {
        const value = args[0];
        if (
          value !== undefined &&
          (
            value.startsWith("pt_") ||
            value === "after_desc" ||
            value === "before_desc" ||
            value === "personality" ||
            value === "scenario"
          )
        ) {
          position = value;
          return;
        }
        return false;
      }
      case "disable_ui_prompt":
        return args[0] === "post_history_instructions" ||
          args[0] === "system_prompt"
          ? undefined
          : false;
      case "scan_depth":
      case "inject_lore":
      case "inject_at":
      case "inject_replace":
      case "inject_prepend":
      case "ignore_on_max_context":
      case "additional_keys":
      case "exclude_keys":
      case "exclude_keys_all":
      case "match_full_word":
      case "match_partial_word":
      case "activate":
      case "dont_activate":
      case "probability":
      case "priority":
      case "unrecursive":
      case "recursive":
      case "no_recursive_search":
        return;
      default:
        return false;
    }
  }

  for (const line of lines) {
    if ((line.isFallback || line.fallback) && !suspended) continue;
    active.push(line);
    suspended = visit(line) === false;
  }
  return { position, depth, role, active };
}

export function readLoreDecorators(content: string, stash?: unknown) {
  if (Array.isArray(stash) && stash.length > 0) {
    const lines: DecoratorRecord[] = [];
    for (const d of stash) {
      if (!d || typeof d.name !== "string") continue;
      const args = Array.isArray(d.args) ? d.args.filter((a: unknown) => typeof a === "string") : [];
      lines.push({ name: d.name, args, fallback: d.fallback === true || d.isFallback === true });
    }
    return { ...resolveLoreDecorators(lines), remainingContent: content };
  }
  const { decorators, remainingContent } = content.trimStart().startsWith("@@")
    ? parseDecorators(content)
    : { decorators: [], remainingContent: content };
  return { ...resolveLoreDecorators(decorators), remainingContent };
}

/**
 * Apply a single inject_lore mutation. append/prepend join with space,
 * replace uses JS String.replace (first occurrence only).
 */
export function applyInjectMerge(
  targetContent: string,
  injectorContent: string,
  operation: "append" | "prepend" | "replace",
  param: string,
): string {
  switch (operation) {
    case "append":
      return `${targetContent} ${injectorContent}`;
    case "prepend":
      return `${injectorContent} ${targetContent}`;
    case "replace":
      return targetContent.replace(param, injectorContent);
  }
}

export function applyDecoratorsToEntry(
  entry: Pick<LumiWorldBookEntry, "key" | "extensions"> & { readonly keysecondary?: readonly string[] },
  decorators: readonly ParsedDecorator[],
): ApplyDecoratorsResult {
  const state: MutableState = {
    additionalKeyGroups: [],
    probabilities: [],
    reverse_depth_seen: false,
  };
  const applied: ParsedDecorator[] = [];
  const stashed: ParsedDecorator[] = [];
  const dropped: DroppedDecorator[] = [];

  for (const dec of resolveLoreDecorators(decorators).active) {
    const outcome = applyOne(dec, state);
    if (outcome.kind === "applied") {
      applied.push(dec);
    } else if (outcome.kind === "stashed") {
      stashed.push(dec);
    } else {
      dropped.push({ decorator: dec, reason: outcome.reason });
    }
  }

  const patch: Partial<LumiWorldBookEntry> = {};
  if (state.position !== undefined) patch.position = state.position;
  if (state.depth !== undefined) patch.depth = state.depth;
  if (state.role !== undefined) patch.role = state.role;
  if (state.scan_depth !== undefined) patch.scan_depth = state.scan_depth;
  if (state.priority !== undefined) patch.priority = state.priority;
  if (state.probabilities.length) {
    patch.probability = state.probabilities[state.probabilities.length - 1]!;
    patch.use_probability = true;
  }
  if (state.match_whole_words !== undefined) patch.match_whole_words = state.match_whole_words;
  if (state.prevent_recursion !== undefined) patch.prevent_recursion = state.prevent_recursion;
  if (state.exclude_recursion !== undefined) patch.exclude_recursion = state.exclude_recursion;
  if (state.constant !== undefined) patch.constant = state.constant;
  if (state.disabled !== undefined) patch.disabled = state.disabled;

  let extOut: Record<string, unknown> | null = null;
  const ensureExt = (): Record<string, unknown> => {
    if (!extOut) extOut = { ...entry.extensions };
    return extOut;
  };

  if (state.probabilities.length > 1) ensureExt()["_risu_prior_probabilities"] = state.probabilities.slice(0, -1);
  // A stored false alone cannot distinguish an explicit override from the card default.
  if (state.match_whole_words === false) ensureExt()["_risu_match_partial_word"] = true;
  if (state.prevent_recursion === false) ensureExt()["_risu_recursive"] = true;
  if (state.constant === true) ensureExt()["_risu_force_activate"] = true;

  // Position 0 alone cannot distinguish before_desc from ordinary lore.
  if (state.position === 0 || state.position === 1) {
    ensureExt()["_risu_description_side"] = state.position === 0 ? "before" : "after";
  }

  // Risu ANDs each additional_keys group with primary keys, never ORs into key[].
  if (state.additionalKeyGroups.length > 0) {
    const existingSecondary = entry.keysecondary ?? [];
    if (existingSecondary.length === 0) {
      patch.keysecondary = [...state.additionalKeyGroups[0]!];
      patch.selective = true;
      patch.selective_logic = 2;
    }
    if (state.additionalKeyGroups.length > 1 || existingSecondary.length > 0) {
      ensureExt()["_risu_additional_keys"] = state.additionalKeyGroups.map((group) => [...group]);
    }
  }

  if (state.position === 4) {
    ensureExt()["_risu_depth_direction"] = state.reverse_depth_seen ? "from_end" : "from_start";
    if (state.reverse_depth_seen) ensureExt()["_risu_reverse_depth_note"] = "reverse_depth counts from the end of chat history.";
  }

  if (extOut) {
    patch.extensions = extOut;
  }

  return { patch, applied, stashed, dropped };
}


type ApplyOutcome =
  | { kind: "applied" }
  | { kind: "stashed"; reason: string }
  | { kind: "dropped"; reason: string };

function applyOne(dec: ParsedDecorator, state: MutableState): ApplyOutcome {
  const { name, args } = dec;
  switch (name) {
    case "position": {
      const v = args[0];
      if (v === undefined) return { kind: "dropped", reason: "missing position arg" };
      if (v === "before_desc") {
        state.position = 0; // Lumi `before`
        return { kind: "applied" };
      }
      if (v === "after_desc") {
        state.position = 1; // Lumi `after`
        return { kind: "applied" };
      }
      if (v === "personality" || v === "scenario" || v.startsWith("pt_")) {
        return { kind: "stashed", reason: `position=${v} has no Lumi equivalent` };
      }
      return { kind: "dropped", reason: `unknown position value: ${v}` };
    }
    case "depth": {
      const intArg = args[0];
      if (intArg === undefined) return { kind: "dropped", reason: "missing depth arg" };
      const n = parseInt(intArg, 10);
      if (Number.isNaN(n)) return { kind: "dropped", reason: `depth NaN: ${intArg}` };
      state.position = 4; // Lumi `depth`
      state.depth = n;
      state.reverse_depth_seen = false;
      return { kind: "applied" };
    }
    case "reverse_depth": {
      const intArg = args[0];
      if (intArg === undefined) return { kind: "dropped", reason: "missing reverse_depth arg" };
      const n = parseInt(intArg, 10);
      if (Number.isNaN(n)) return { kind: "dropped", reason: `reverse_depth NaN: ${intArg}` };
      state.position = 4;
      state.depth = n;
      state.reverse_depth_seen = true;
      return { kind: "applied" };
    }
    case "role": {
      const v = args[0];
      if (v === "user" || v === "assistant" || v === "system") {
        state.role = v;
        return { kind: "applied" };
      }
      return { kind: "dropped", reason: `invalid role: ${v}` };
    }
    case "scan_depth": {
      // NaN propagates as null (Lumi default), matching Risu's no-NaN-check.
      const intArg = args[0];
      if (intArg === undefined) return { kind: "applied" };
      const n = parseInt(intArg, 10);
      if (Number.isNaN(n)) return { kind: "applied" };
      state.scan_depth = n;
      return { kind: "applied" };
    }
    case "priority": {
      const intArg = args[0];
      if (intArg === undefined) return { kind: "dropped", reason: "missing priority arg" };
      const n = parseInt(intArg, 10);
      if (Number.isNaN(n)) return { kind: "dropped", reason: `priority NaN: ${intArg}` };
      state.priority = n;
      return { kind: "applied" };
    }
    case "ignore_on_max_context": {
      state.priority = -1000;
      return { kind: "applied" };
    }
    case "probability": {
      // Both engines use 0-100. Lumi gates rolls on use_probability=true,
      // Risu always rolls when @@probability is present, so set the flag.
      const intArg = args[0];
      if (intArg === undefined) return { kind: "dropped", reason: "missing probability arg" };
      const n = parseInt(intArg);
      if (Number.isNaN(n)) return { kind: "dropped", reason: `probability NaN: ${intArg}` };
      state.probabilities.push(Math.max(0, Math.min(100, n)));
      return { kind: "applied" };
    }
    case "additional_keys": {
      if (args.length === 0) return { kind: "applied" };
      state.additionalKeyGroups.push([...args]);
      return { kind: "applied" };
    }
    case "match_full_word": {
      state.match_whole_words = true;
      return { kind: "applied" };
    }
    case "match_partial_word": {
      state.match_whole_words = false;
      return { kind: "applied" };
    }
    case "unrecursive": {
      // Skip recursive-prompt push: this entry's content doesn't propagate
      // into subsequent recursive scan passes.
      state.prevent_recursion = true;
      return { kind: "applied" };
    }
    case "recursive": {
      state.prevent_recursion = false;
      return { kind: "applied" };
    }
    case "no_recursive_search": {
      // Entry's keys are only matched against the original chat messages,
      // never against accumulated lorebook content. Activates only on pass 0.
      state.exclude_recursion = true;
      return { kind: "applied" };
    }
    case "activate": {
      state.constant = true;
      delete state.disabled;
      return { kind: "applied" };
    }
    case "dont_activate": {
      state.disabled = true;
      delete state.constant;
      return { kind: "applied" };
    }
    case "end": {
      // Risu sends forward depth zero to postEverything, even after @@reverse_depth.
      state.position = 4;
      state.depth = 0;
      state.reverse_depth_seen = false;
      return { kind: "applied" };
    }
    default: {
      if (TIER2_DECORATOR_NAMES.has(name)) {
        return { kind: "stashed", reason: `Tier 2: needs runtime intercept` };
      }
      return { kind: "dropped", reason: `unknown decorator: ${name}` };
    }
  }
}

// Recognised by Risu but not yet implemented in Lumi-side mapping.
// Stashed on extensions._risu_decorators for future runtime intercept.
const TIER2_DECORATOR_NAMES: ReadonlySet<string> = new Set([
  "is_greeting",
  "activate_only_after",
  "activate_only_every",
  "keep_activate_after_match",
  "dont_activate_after_match",
  "exclude_keys",
  "exclude_keys_all",
  "disable_ui_prompt",
  "is_user_icon",
  "instruct_depth",
  "reverse_instruct_depth",
  "instruct_scan_depth",
  "inject_lore",
  "inject_at",
  "inject_replace",
  "inject_prepend",
]);

/** Exported for use in the integration mapper + test verification. */
export const TIER1_DECORATORS = TIER1_DECORATOR_NAMES;
export const TIER2_DECORATORS = TIER2_DECORATOR_NAMES;
