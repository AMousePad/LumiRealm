import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test("message idle duration reports no time for the greeting", () => {
  expect(render("{{messageidleduration}}")).toBe("[Cannot get time]");
});

test("a message without an earlier user message keeps its own result", () => {
  const chat = { messages: [{ role: "user" as const, content: "Hi", createdAt: 1000 }] };
  expect(render("{{messageidleduration}}", { chat, currentMessageIndexOverride: 0 })).toBe("[No previous user message found]");
});
