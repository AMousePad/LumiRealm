import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test("a legacy if without a condition keeps its body", () => {
  expect(render("{#if\nbody#}")).toBe("body");
  expect(render("{#if \nbody#}")).toBe("");
  expect(render("{#if 0\nbody#}")).toBe("");
});
