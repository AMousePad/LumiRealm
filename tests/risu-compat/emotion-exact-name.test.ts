import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const character = { emotionImages: { sad: { imageIds: ["sad-id"], ext: "png" } } };
const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test("an unknown emotion renders nothing instead of the closest name", () => {
  expect(render("{{emotion::joy}}", { character })).toBe("");
});

test("emotion names still match without case", () => {
  expect(render("{{emotion::SAD}}", { character })).toContain("/api/v1/images/sad-id");
});
