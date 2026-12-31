import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test.each(["{{\nuser}}", "{{user\r\n}}", "{{\tuser}}", "{{\u3000user\u00a0}}"])("whitespace around a macro name is ignored: %j", (template) => {
  expect(render(template)).toBe("User");
});

test("a line break before the arguments keeps the macro working", () => {
  expect(render("{{getvar\n::hp}}", { variables: { chat: { hp: "3" } } })).toBe("3");
});
