import type { MacroHandler } from "../../core/cbs/index.js";
import { registry } from "../registry.js";

function register(name: string, handler: MacroHandler, description: string): void {
  registry.register({ name, handler, description, category: "Risu / Variables", scoped: false });
}

// Risu hides these under rmVar and executes them under runVar. Every other pass returns null, which leaves
// the macro literal.
type SetvarMode = "hide" | "run" | "literal";
function setvarMode(ctx: { rmVar?: boolean; runVar?: boolean }): SetvarMode {
  if (ctx.rmVar) return "hide";
  if (ctx.runVar) return "run";
  return "literal";
}

function leaveVarLiteral(ctx: { commit: boolean; promptRegexLiteralVars?: boolean }): boolean {
  return !ctx.commit || ctx.promptRegexLiteralVars === true;
}

register("getvar", (ctx, a) => ctx.vars.get("local", String(a[0])),
  "Reads a local chat variable. Empty string if unset.");

register("setvar", (ctx, a, raw) => {
  const mode = setvarMode(ctx);
  if (mode === "hide") return "";
  if (mode === "literal") return `{{${raw}}}`;
  ctx.vars.set("local", String(a[0]), a[1] ?? "null");
  return "";
}, "Sets a local chat variable.");

register("addvar", (ctx, a, raw) => {
  const mode = setvarMode(ctx);
  if (mode === "hide") return "";
  if (mode === "literal") return `{{${raw}}}`;
  ctx.vars.add("local", String(a[0]), Number(a[1]));
  return "";
}, "Adds delta to a local chat variable (coerces current value to number).");

register("setdefaultvar", (ctx, a, raw) => {
  const mode = setvarMode(ctx);
  if (mode === "hide") return "";
  if (mode === "literal") return `{{${raw}}}`;
  const name = String(a[0]);
  const current = ctx.vars.get("local", name);
  if (!current || current === "null") {
    ctx.vars.set("local", name, a[1] ?? "null");
  }
  return "";
}, "Sets a local chat variable only if its current value is the empty string (Risu falsy check).");

register("getglobalvar", (ctx, a) => ctx.vars.get("global", String(a[0])),
  "Reads a global chat variable.");

register("tempvar", (ctx, a) => ctx.tempVars[String(a[0])] ?? "",
  "Reads a temporary variable (per-evaluation scope).");

register("settempvar", (ctx, a) => {
  ctx.tempVars[String(a[0])] = a[1];
  return "";
}, "Sets a temporary variable.");

register("deletevar", (ctx, a) => {
  if (leaveVarLiteral(ctx)) return `{{deletevar::${(a[0] ?? "")}}}`;
  ctx.vars.delete("local", a[0] ?? "");
  return "";
}, "Deletes a local chat variable.");
register("flushvar", (ctx, a) => {
  if (leaveVarLiteral(ctx)) return `{{flushvar::${(a[0] ?? "")}}}`;
  ctx.vars.delete("local", a[0] ?? "");
  return "";
}, "Alias of deletevar.");

register("getchatvar", (ctx, a) => ctx.vars.get("local", a[0] ?? ""),
  "Reads a chat-scoped variable (aliased to local in Risu).");
register("setchatvar", (ctx, a) => {
  if (leaveVarLiteral(ctx)) return `{{setchatvar::${(a[0] ?? "")}::${(a[1] ?? "")}}}`;
  ctx.vars.set("local", a[0] ?? "", a[1] ?? "");
  return "";
}, "Sets a chat-scoped variable.");

register("return", (ctx, a) => {
  ctx.tempVars.__return__ = a[0];
  ctx.tempVars.__force_return__ = "1";
  return "";
}, "Halts further macro resolution, returns the given value as the entire parser output (Risu parity).");
