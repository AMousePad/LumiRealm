import { expect, test } from "bun:test";
import { hasSetvarFamily, stripSetvarSpans } from "../../src/interpreter/evaluator/strip-setvar.js";

test.each(["{{set-var::x::1}}", "{{set var::x::1}}", "{{Add-Var::x::1}}", "{{setdefault_var::x::1}}", "{{setvar:x:1}}"])("%s runs in the variable pass", (span) => {
  const ran: string[] = [];
  expect(stripSetvarSpans(`a${span}b`, (s) => { ran.push(s); return ""; }).text).toBe("ab");
  expect(ran).toEqual([span]);
});

test("other macros do not start the variable pass", () => {
  expect(hasSetvarFamily("{{getvar::setvar}} setvar::x {{setchatvar::x::1}}")).toBe(false);
});
