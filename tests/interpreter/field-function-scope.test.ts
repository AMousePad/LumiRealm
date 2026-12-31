import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test("a field cannot call a function defined by its caller", () => {
  expect(render("{{#func f}}F{{/func}}{{description}}", { character: { description: "D {{call::f}}" } })).toBe("D {{call::f}}");
});

test("a function defined in a field does not leak to the caller", () => {
  expect(render("{{description}}{{call::g}}", { character: { description: "{{#func g}}G{{/func}}{{call::g}}" } })).toBe("G{{call::g}}");
});
