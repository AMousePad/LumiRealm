import type { LumiWorldBookEntry } from "../lumiverse/types.js";

export interface ParsedDecorator {
  readonly name: string;
  readonly args: readonly string[];
  readonly isFallback: boolean;
  readonly lineIndex: number;
}

export interface DecoratorParseResult {
  readonly decorators: readonly ParsedDecorator[];
  readonly remainingContent: string;
}

export function parseDecorators(content: string): DecoratorParseResult {
  const lines = content.trim().split("\n");
  const decorators: ParsedDecorator[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = (lines[i] ?? "").trim();
    if (line === "@@@end") line = "@@end";
    if (!line.startsWith("@@")) {
      const rest = lines.slice(i).join("\n").trim();
      return { decorators, remainingContent: rest };
    }
    const isFallback = line.startsWith("@@@");
    const prefixLen = isFallback ? 3 : 2;
    let spaceIdx = line.indexOf(" ");
    if (spaceIdx === -1) spaceIdx = line.length;
    const name = line.slice(prefixLen, spaceIdx);
    if (name === "") continue;
    const argString = line.slice(spaceIdx);
    const args = argString
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    decorators.push({ name, args, isFallback, lineIndex: i });
  }
  return { decorators, remainingContent: "" };
}


export function serializeDecorator(d: ParsedDecorator): string {
  const prefix = d.isFallback ? "@@@" : "@@";
  if (d.args.length === 0) return `${prefix}${d.name}`;
  return `${prefix}${d.name} ${d.args.join(", ")}`;
}

const TIER1_DECORATOR_NAMES: ReadonlySet<string> = new Set([
  "position",
  "depth",
  "reverse_depth",
  "role",
  "scan_depth",
  "priority",
  "probability",
  "ignore_on_max_context",
  "match_full_word",
  "match_partial_word",
  "unrecursive",
  "recursive",
  "no_recursive_search",
  "activate",
  "dont_activate",
  "end",
]);

interface DroppedDecorator {
  readonly decorator: ParsedDecorator;
  readonly reason: string;
}

export interface ApplyDecoratorsResult {
  readonly patch: Partial<LumiWorldBookEntry>;
  readonly applied: readonly ParsedDecorator[];
  readonly stashed: readonly ParsedDecorator[];
  readonly dropped: readonly DroppedDecorator[];
}

interface MutableState {
  position?: number;
  depth?: number;
  role?: string;
  scan_depth?: number | null;
  priority?: number;
  probability?: number;
  use_probability?: boolean;
  match_whole_words?: boolean;
  prevent_recursion?: boolean;
  exclude_recursion?: boolean;
  constant?: boolean;
  disabled?: boolean;
  reverse_depth_seen: boolean;
}

export function applyDecoratorsToEntry(
  entry: Pick<LumiWorldBookEntry, "key" | "extensions">,
  decorators: readonly ParsedDecorator[],
): ApplyDecoratorsResult {
  const state: MutableState = {
    reverse_depth_seen: false,
  };
  const applied: ParsedDecorator[] = [];
  const stashed: ParsedDecorator[] = [];
  const dropped: DroppedDecorator[] = [];

  let suspended = false;

  for (const dec of decorators) {
    if (dec.isFallback && !suspended) {
      continue;
    }
    suspended = false;

    const outcome = applyOne(dec, state);
    if (outcome.kind === "applied") {
      applied.push(dec);
    } else if (outcome.kind === "stashed") {
      stashed.push(dec);
      suspended = suspendsInRisu(dec);
    } else {
      dropped.push({ decorator: dec, reason: outcome.reason });
      suspended = true;
    }
  }

  const patch: Partial<LumiWorldBookEntry> = {};
  if (state.position !== undefined) patch.position = state.position;
  if (state.depth !== undefined) patch.depth = state.depth;
  if (state.role !== undefined) patch.role = state.role;
  if (state.scan_depth !== undefined) patch.scan_depth = state.scan_depth;
  if (state.priority !== undefined) patch.priority = state.priority;
  if (state.probability !== undefined) {
    patch.probability = state.probability;
    patch.use_probability = true;
  }
  if (state.match_whole_words !== undefined) patch.match_whole_words = state.match_whole_words;
  if (state.prevent_recursion !== undefined) patch.prevent_recursion = state.prevent_recursion;
  if (state.exclude_recursion !== undefined) patch.exclude_recursion = state.exclude_recursion;
  if (state.constant !== undefined) patch.constant = state.constant;
  if (state.disabled !== undefined) patch.disabled = state.disabled;

  if (state.reverse_depth_seen) {
    const ext = { ...entry.extensions };
    ext["_risu_reverse_depth_note"] =
      "reverse_depth applied as Lumi position=4 depth=N. Risu counts from chat start, Lumi from end.";
    patch.extensions = ext;
  }

  return { patch, applied, stashed, dropped };
}


const SUSPENDING_DECORATORS: ReadonlySet<string> = new Set([
  "keep_activate_after_match",
  "dont_activate_after_match",
  "instruct_depth",
  "reverse_instruct_depth",
  "instruct_scan_depth",
  "is_user_icon",
]);

function suspendsInRisu({ name, args }: ParsedDecorator): boolean {
  switch (name) {
    case "is_greeting":
    case "activate_only_after":
    case "activate_only_every":
      return Number.isNaN(parseInt(args[0] ?? "", 10));
    case "disable_ui_prompt":
      return args[0] !== "post_history_instructions" && args[0] !== "system_prompt";
    default:
      return SUSPENDING_DECORATORS.has(name);
  }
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
        state.position = 0;
        return { kind: "applied" };
      }
      if (v === "after_desc") {
        state.position = 1;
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
      state.position = 4;
      state.depth = n;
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
      const intArg = args[0];
      if (intArg === undefined) return { kind: "dropped", reason: "missing probability arg" };
      const n = parseInt(intArg, 10);
      if (Number.isNaN(n)) return { kind: "dropped", reason: `probability NaN: ${intArg}` };
      state.probability = n;
      state.use_probability = true;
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
      state.prevent_recursion = true;
      return { kind: "applied" };
    }
    case "recursive": {
      state.prevent_recursion = false;
      return { kind: "applied" };
    }
    case "no_recursive_search": {
      state.exclude_recursion = true;
      return { kind: "applied" };
    }
    case "activate": {
      state.constant = true;
      return { kind: "applied" };
    }
    case "dont_activate": {
      state.disabled = true;
      return { kind: "applied" };
    }
    case "end": {
      state.position = 4;
      state.depth = 0;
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

const TIER2_DECORATOR_NAMES: ReadonlySet<string> = new Set([
  "is_greeting",
  "activate_only_after",
  "activate_only_every",
  "keep_activate_after_match",
  "dont_activate_after_match",
  "additional_keys",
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

export const TIER1_DECORATORS = TIER1_DECORATOR_NAMES;
export const TIER2_DECORATORS = TIER2_DECORATOR_NAMES;
