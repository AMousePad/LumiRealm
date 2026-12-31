import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

const modulesByNamespace = { empty: [] };

test("an attached module without assets lists as an empty array", () => {
  expect(render("{{moduleassetlist::empty}}", { modulesByNamespace })).toBe("[]");
  expect(render("{{#each {{moduleassetlist::empty}} as a}}<{{slot::a}}>{{/each}}", { modulesByNamespace })).toBe("");
});

test("an unknown module still returns an empty string", () => {
  expect(render("{{moduleassetlist::missing}}", { modulesByNamespace })).toBe("");
});
