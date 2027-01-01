import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

const LIMIT = "ERROR: Call stack limit reached";

test("unbounded recursion replaces the whole output with the error", () => {
  expect(render("before {{description}}", { character: { description: "A {{description}}" } })).toBe(LIMIT);
  expect(render("{{description}}", { character: { description: "d{{personality}}", personality: "p{{description}}" } })).toBe(LIMIT);
  expect(render("{{description}}", { character: { description: "A {{description}} {{description}}" } })).toBe(LIMIT);
});

test("separate top-level field reads do not consume the limit", () => {
  expect(render("{{description}}".repeat(30), { character: { description: "{{char}}" } })).toBe("Character".repeat(30));
});
