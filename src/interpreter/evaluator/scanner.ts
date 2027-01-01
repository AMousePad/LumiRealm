import type { Block, EvaluatorBudget, EvaluatorCtx } from "./types.js";
import { closeBlock, cropWhenArm, escapeDisplay, isOpaque, openBlock, trimLines } from "./scoped.js";
import { legacyBlockMatcher } from "./legacy.js";
import { parseArray } from "./parse-array.js";
import { lookup } from "./dispatch.js";
import { normalizeMacroName } from "../../core/cbs/index.js";

const DEPTH_LIMIT = 10_000;
const ALLOC_LIMIT = 64 << 20;
const DEPTH_ERROR = "ERROR: Call stack limit reached";
const ALLOC_ERROR = "ERROR: Allocation limit reached";

class BudgetError extends Error {}

interface Scope {
  // null is an unclosed `{{`.
  readonly block: Block | null;
  text: string;
}

interface Frame {
  source: string;
  pointer: number;
  readonly scopes: Scope[];
  opaque: boolean;
  readonly ctx: EvaluatorCtx;
}

type Functions = Map<string, string>;

function splitMacroArgs(payload: string): { name: string; args: string[] } {
  const colon = payload.indexOf(":");
  const parts = payload.split(colon !== -1 && payload[colon + 1] === ":" ? "::" : ":");
  return { name: parts[0] ?? "", args: parts.slice(1) };
}

function spend(budget: EvaluatorBudget, units: number): void {
  budget.alloc -= units;
  // Negated so a NaN charge fails too.
  if (!(budget.alloc >= 0)) throw new BudgetError(ALLOC_ERROR);
}

function callHandler(payload: string, name: string, args: string[], ctx: EvaluatorCtx): string | null {
  const entry = lookup(name);
  if (!entry) return null;
  try {
    return entry.handler(ctx, args, payload);
  } catch (error) {
    if (error instanceof BudgetError || isStackOverflow(error)) throw error;
    return null;
  }
}

function isStackOverflow(error: unknown): boolean {
  return error instanceof RangeError && /call stack|too much recursion/i.test(error.message);
}

function dispatchLeaf(payload: string, ctx: EvaluatorCtx): string | null {
  const isRaw = (text: string): boolean => text === `{{${payload}}}`;
  if (payload.startsWith("? ")) return callHandler("calc::" + payload.slice(2), "calc", [payload.slice(2)], ctx);

  const { name, args } = splitMacroArgs(payload);
  const resolved = ctx.resolveLeaf?.(name, args, payload);
  if (resolved) {
    return !resolved.terminal && resolved.text.includes("{{") && !isRaw(resolved.text)
      ? evaluate(resolved.text, ctx) : resolved.text;
  }
  const result = callHandler(payload, name, args, ctx);
  return ctx.reparseMacroResults === true && typeof result === "string" && result.includes("{{") && !isRaw(result)
    ? evaluate(result, ctx) : result;
}

function rewindLastWord(root: string): string {
  const trimmed = root.trimEnd();
  let at = trimmed.length - 1;
  while (at > 0 && trimmed[at] !== " " && trimmed[at] !== "\n" && trimmed[at] !== "\t") at--;
  return trimmed.slice(0, Math.max(at, 0)).trimEnd();
}

function rewindLastSentence(root: string): string {
  const trimmed = root.trimEnd();
  let at = trimmed.length - 1;
  while (at >= 0 && !".!?\n".includes(trimmed[at]!)) at--;
  return trimmed.slice(0, at + 1).trimEnd();
}

function newFrame(template: string, ctx: EvaluatorCtx, budget: EvaluatorBudget): Frame {
  if (budget.depth >= DEPTH_LIMIT) throw new BudgetError(DEPTH_ERROR);
  const source = template.replace(/<(user|char|bot)>/gi, "{{$1}}");
  spend(budget, source.length);
  budget.depth++;
  const frameCtx: EvaluatorCtx = Object.assign(Object.create(Object.getPrototypeOf(ctx) ?? null), ctx, {
    budget,
    tempVars: Object.create(null) as EvaluatorCtx["tempVars"],
    evaluate: (text: string) => evaluate(text, frameCtx),
    charge: (units: number) => spend(budget, units),
  });
  return { source, pointer: 0, scopes: [{ block: null, text: "" }], opaque: false, ctx: frameCtx };
}

const top = (frame: Frame): Scope => frame.scopes[frame.scopes.length - 1]!;

function unwind(frame: Frame): string {
  let out = frame.scopes[0]!.text;
  for (const scope of frame.scopes.slice(1)) out += (scope.block ? "<" : "{{") + scope.text;
  return out;
}

function swapWhenArm(frame: Frame, when: Extract<Block, { type: "when" }>): void {
  const { text } = frame.scopes.pop()!;
  if (when.truthy) top(frame).text += cropWhenArm(text, when.keep, true, false);
  frame.scopes.push({ block: { ...when, evaluated: !when.truthy }, text: "" });
  frame.opaque = when.truthy;
}

function open(frame: Frame, tag: string): void {
  const { block: current } = top(frame);
  if (tag === ":else" && current?.type === "when" && current.truthy === current.evaluated) {
    swapWhenArm(frame, current);
    return;
  }
  if (frame.opaque) {
    top(frame).text += `{{${tag}}}`;
    if (tag !== ":else") frame.scopes.push({ block: { type: "marker" }, text: "" });
    return;
  }
  const block = openBlock(tag, frame.ctx);
  if (!block) {
    top(frame).text += `{{${tag}}}`;
    return;
  }
  frame.scopes.push({ block, text: "" });
  frame.opaque = isOpaque(block);
}

function close(frame: Frame, tag: string, functions: Functions, budget: EvaluatorBudget): void {
  const { block, text } = frame.scopes.pop()!;
  const parent = top(frame);
  if (block!.type === "marker") {
    parent.text += `${text}{{${tag}}}`;
    return;
  }
  frame.opaque = false;
  if (block!.type === "function") {
    functions.set(block!.name, text.trim());
  } else if (block!.type === "each") {
    // Spliced back into the source, so the items are parsed in place as part of this scan.
    const items = expandEach(block!, text, budget);
    frame.source = items + frame.source.slice(frame.pointer);
    frame.pointer = 0;
  } else if (block!.type === "pure-display") {
    parent.text += escapeDisplay(text);
  } else {
    parent.text += closeBlock(text, block!);
  }
}

function expandEach(block: Extract<Block, { type: "each" }>, text: string, budget: EvaluatorBudget): string {
  const at = block.spec.lastIndexOf(" as ");
  const cut = at === -1 ? block.spec.lastIndexOf(" ") : at;
  if (cut === -1) return "";
  const slot = `{{slot::${at === -1 ? block.spec.slice(cut + 1) : block.spec.slice(at + 4).trim()}}}`;
  const body = block.keep ? text : trimLines(text);
  let out = "";
  for (const item of parseArray(block.spec.slice(0, cut))) {
    const expanded = body.replaceAll(slot, typeof item === "string" ? item : JSON.stringify(item));
    spend(budget, expanded.length);
    out += expanded;
  }
  return block.keep ? out : out.trim();
}

function functionBody(tag: string, functions: Functions): string | undefined {
  const args = tag.split("::").slice(1);
  let body = functions.get(args[0] ?? "");
  if (body === undefined) return undefined;
  for (const [i, arg] of args.entries()) body = body.replaceAll(`{{arg::${i}}}`, arg);
  return body;
}

function run(template: string, ctx: EvaluatorCtx, budget: EvaluatorBudget): string {
  const functions: Functions = new Map();
  const frames = [newFrame(template, ctx, budget)];
  const token = /\{[{#]|\}\}|#\}/g;

  const finish = (output: string): void => {
    frames.pop();
    budget.depth--;
    const caller = frames[frames.length - 1];
    if (caller) top(caller).text += output;
  };

  for (;;) {
    const frame = frames[frames.length - 1]!;
    token.lastIndex = frame.pointer;
    const match = token.exec(frame.source);
    if (!match) {
      top(frame).text += frame.source.slice(frame.pointer);
      const output = unwind(frame);
      finish(output);
      if (frames.length === 0) return output;
      continue;
    }
    top(frame).text += frame.source.slice(frame.pointer, match.index);
    frame.pointer = match.index + 2;

    if (match[0][0] === "{") {
      frame.scopes.push({ block: null, text: "" });
      continue;
    }
    if (frame.scopes.length === 1 || top(frame).block) {
      top(frame).text += match[0];
      continue;
    }
    const tag = frame.scopes.pop()!.text;
    const scope = top(frame);

    if (match[0] === "#}") {
      scope.text += legacyBlockMatcher(tag) ?? `{#${tag}#}`;
      continue;
    }
    if (tag[0] === "#" || tag[0] === ":") {
      open(frame, tag);
      continue;
    }
    if (tag[0] === "/" && tag[1] !== "/" && scope.block) {
      close(frame, tag, functions, budget);
      continue;
    }
    if (frame.opaque) {
      scope.text += `{{${tag}}}`;
      continue;
    }
    if (tag.startsWith("call::")) {
      const body = functionBody(tag, functions);
      if (body === undefined) scope.text += `{{${tag}}}`;
      else frames.push(newFrame(body, frame.ctx, budget));
      continue;
    }

    const name = normalizeMacroName(splitMacroArgs(tag).name);
    if (name === "bkspc" || name === "erase") {
      scope.text = name === "bkspc" ? rewindLastWord(scope.text) : rewindLastSentence(scope.text);
      continue;
    }
    const result = dispatchLeaf(tag, frame.ctx);
    const { tempVars } = frame.ctx;
    if (tempVars.__force_return__) {
      const output = tempVars.__return__ ?? "null";
      finish(output);
      if (frames.length === 0) return output;
      continue;
    }
    scope.text += result ?? `{{${tag}}}`;
    spend(budget, result?.length ?? 0);
  }
}

export function evaluate(template: string, ctx: EvaluatorCtx): string {
  if (typeof template !== "string" || !/\{[{#]|<(?:user|char|bot)>/i.test(template)) return template ?? "";
  if (ctx.budget) {
    const { depth } = ctx.budget;
    try {
      return run(template, ctx, ctx.budget);
    } finally {
      ctx.budget.depth = depth;
    }
  }
  try {
    return run(template, ctx, { depth: 0, alloc: ALLOC_LIMIT });
  } catch (error) {
    if (error instanceof BudgetError) return error.message;
    if (isStackOverflow(error)) return DEPTH_ERROR;
    throw error;
  }
}
