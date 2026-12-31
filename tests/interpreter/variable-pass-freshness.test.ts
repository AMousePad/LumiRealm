import { expect, test } from "bun:test";
import { buildEvaluatorContext } from "../../src/interpreter/evaluator/context.js";
import { evaluate } from "../../src/interpreter/evaluator/scanner.js";

function pass(chatId: string, template: string, chat: Record<string, string>, writes?: Map<string, string | null>): string {
  return evaluate(template, buildEvaluatorContext({
    chatId, userName: "User", charName: "Character", character: {}, chat: {}, variables: { chat }, commit: true,
    ...(writes ? { runVar: true, localVarSink: (name: string, value: string | null) => { writes.set(name, value); } } : {}),
  }));
}

test("a later variable pass reads the value written between passes", () => {
  const writes = new Map<string, string | null>();
  pass("fresh-pass", "{{setvar::hp::10}}", {}, writes);
  pass("fresh-pass", "{{addvar::hp::5}}", { hp: "50" }, writes);
  expect(writes.get("hp")).toBe("55");
});

test("prompt reads after a variable pass use the stored value", () => {
  pass("fresh-prompt", "{{setvar::hp::10}}", {}, new Map());
  expect(pass("fresh-prompt", "{{getvar::hp}}", { hp: "50" })).toBe("50");
});

test("writes stay visible across messages in one pass", () => {
  const writes = new Map<string, string | null>();
  pass("same-pass", "{{setvar::hp::10}}{{addvar::hp::5}}", {}, writes);
  expect(writes.get("hp")).toBe("15");
});
