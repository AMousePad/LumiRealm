import type { Block, EvaluatorCtx } from "./types.js";

function isTruthy(s: string | undefined): boolean {
  return s === "true" || s === "1";
}

export function trimLines(p1: string): string {
  return p1.trim().split("\n").map((v) => v.trimStart()).join("\n").trim();
}

export function risuEscape(text: string): string {
  return text.replace(/[{}()]/g, (f) => {
    switch (f) {
      case "{": return "";
      case "}": return "";
      case "(": return "";
      case ")": return "";
      default: return f;
    }
  });
}

function when(truthy: boolean, keep = false): Block {
  return { type: "when", truthy, keep, evaluated: truthy };
}

export function isOpaque(block: Block): boolean {
  switch (block.type) {
    case "ignore": case "pure": case "pure-display": case "escape": case "each": case "function":
      return true;
    case "when":
      return !block.evaluated;
    default:
      return false;
  }
}

export function openBlock(p1: string, ctx: EvaluatorCtx): Block | null {
  if (p1.startsWith("#if")) {
    const statement = p1.split(" ", 2);
    const state = statement[1];
    if (state === "true" || state === "1") {
      return { type: p1.startsWith("#if_pure") ? "ifpure" : "parse" };
    }
    return { type: "ignore" };
  }

  if (p1.startsWith("#when")) {
    if (p1.startsWith("#when ")) {
      const statement = p1.split(" ", 2);
      const state = statement[1];
      return when(isTruthy(state));
    } else if (p1.startsWith("#when::")) {
      const statement = p1.split("::").slice(1);
      if (statement.length === 1) {
        const state = statement[0]!;
        return when(isTruthy(state));
      }
      let mode: "normal" | "keep" | "legacy" = "normal";
      while (statement.length > 1) {
        const condition = statement.pop()!;
        const operator = statement.pop()!;
        switch (operator) {
          case "not":
            statement.push(isTruthy(condition) ? "0" : "1");
            break;
          case "keep":
            mode = "keep";
            statement.push(condition);
            break;
          case "legacy":
            mode = "legacy";
            statement.push(condition);
            break;
          case "and": {
            const c2 = statement.pop();
            statement.push(isTruthy(condition) && isTruthy(c2) ? "1" : "0");
            break;
          }
          case "or": {
            const c2 = statement.pop();
            statement.push(isTruthy(condition) || isTruthy(c2) ? "1" : "0");
            break;
          }
          case "is": {
            const c2 = statement.pop()!;
            statement.push(condition === c2 ? "1" : "0");
            break;
          }
          case "isnot": {
            const c2 = statement.pop()!;
            statement.push(condition !== c2 ? "1" : "0");
            break;
          }
          case "var": {
            const v = ctx.vars.get("local", condition);
            statement.push(isTruthy(v) ? "1" : "0");
            break;
          }
          case "toggle": {
            const v = ctx.vars.get("global", "toggle_" + condition);
            statement.push(isTruthy(v) ? "1" : "0");
            break;
          }
          case "vis": {
            const name = statement.pop()!;
            statement.push(ctx.vars.get("local", name) === condition ? "1" : "0");
            break;
          }
          case "visnot": {
            const name = statement.pop()!;
            statement.push(ctx.vars.get("local", name) !== condition ? "1" : "0");
            break;
          }
          case "tis": {
            const name = statement.pop()!;
            statement.push(ctx.vars.get("global", "toggle_" + name) === condition ? "1" : "0");
            break;
          }
          case "tisnot": {
            const name = statement.pop()!;
            statement.push(ctx.vars.get("global", "toggle_" + name) !== condition ? "1" : "0");
            break;
          }
          case ">": {
            const c2 = statement.pop()!;
            statement.push(parseFloat(c2) > parseFloat(condition) ? "1" : "0");
            break;
          }
          case "<": {
            const c2 = statement.pop()!;
            statement.push(parseFloat(c2) < parseFloat(condition) ? "1" : "0");
            break;
          }
          case ">=": {
            const c2 = statement.pop()!;
            statement.push(parseFloat(c2) >= parseFloat(condition) ? "1" : "0");
            break;
          }
          case "<=": {
            const c2 = statement.pop()!;
            statement.push(parseFloat(c2) <= parseFloat(condition) ? "1" : "0");
            break;
          }
          default:
            statement.push(isTruthy(condition) ? "1" : "0");
        }
      }
      const truthy = isTruthy(statement[0]);
      if (mode === "legacy") return { type: truthy ? "parse" : "ignore" };
      return when(truthy, mode === "keep");
    }
    return when(false);
  }

  if (p1 === "#pure") return { type: "pure" };
  if (p1 === "#pure_display" || p1 === "#puredisplay") return { type: "pure-display" };
  if (p1 === "#code") return { type: "normalize" };
  if (p1.startsWith("#escape")) return { type: "escape", keep: p1.substring(7).trim() === "::keep" };
  if (p1.startsWith("#each")) {
    let spec = p1.substring(5).trim();
    const keep = spec.startsWith("::keep ");
    if (keep) spec = spec.substring(7).trim();
    if (spec.startsWith("as ")) spec = spec.substring(3).trim();
    return { type: "each", spec, keep };
  }
  if (p1.startsWith("#func") && p1.includes(" ")) return { type: "function", name: p1.split(" ")[1]! };

  return null;
}

// An arm loses the line that held only `{{:else}}`, and its blank outer lines unless the block keeps them.
export function cropWhenArm(text: string, keep: boolean, beforeElse: boolean, afterElse: boolean): string {
  const first = text.indexOf("\n");
  if (first === -1) return text;
  const last = text.lastIndexOf("\n");
  if (beforeElse && text.slice(last + 1).trim() === "") text = text.slice(0, last);
  if (afterElse && text.slice(0, first).trim() === "") text = text.slice(first + 1);
  if (keep) return text;
  const lines = text.split("\n");
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === "") start++;
  while (end > start && lines[end - 1]!.trim() === "") end--;
  return lines.slice(start, end).join("\n");
}

export function escapeDisplay(text: string): string {
  return text.trim().replaceAll("{{", "\\{\\{").replaceAll("}}", "\\}\\}");
}

export function closeBlock(text: string, block: Block): string {
  switch (block.type) {
    case "pure":
      return text.trim();
    case "parse":
      return trimLines(text);
    case "ifpure":
      return text;
    case "when":
      return block.evaluated ? cropWhenArm(text, block.keep, false, !block.truthy) : "";
    case "normalize":
      return text.trim()
        .replaceAll("\n", "")
        .replaceAll("\t", "")
        .replaceAll(/\\u([0-9A-Fa-f]{4})/g, (_m, p) => String.fromCharCode(parseInt(p, 16)))
        .replaceAll(/\\(.)/g, (_m, p) => {
          switch (p) {
            case "n": return "\n";
            case "r": return "\r";
            case "t": return "\t";
            case "b": return "\b";
            case "f": return "\f";
            case "v": return "\v";
            case "x": return "\x00";
            default: return p;
          }
        });
    case "escape":
      return risuEscape(block.keep ? text : text.trim());
    default:
      return "";
  }
}
