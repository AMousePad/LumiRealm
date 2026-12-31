import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

const LIMIT = "ERROR: Call stack limit reached";

test("branching recursive calls share one limit", () => {
  expect(render("{{#func f}}a{{call::f}}{{call::f}}{{/func}}{{call::f}}")).toBe("a".repeat(19) + LIMIT.repeat(20));
});

test("sequential calls count against the same limit", () => {
  expect(render("{{#func f}}x{{/func}}" + "{{call::f}}".repeat(21))).toBe("x".repeat(19) + LIMIT.repeat(2));
});
