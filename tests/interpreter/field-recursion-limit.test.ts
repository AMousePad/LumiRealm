import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

const LIMIT = "ERROR: Call stack limit reached";

test("a field that references itself stops at the call stack limit", () => {
  expect(render("{{description}}", { character: { description: "A {{description}}" } }))
    .toBe("A ".repeat(19) + LIMIT);
});

test("mutually recursive fields stop at the call stack limit", () => {
  expect(render("{{description}}", { character: { description: "d{{personality}}", personality: "p{{description}}" } }))
    .toBe("dp".repeat(9) + "d" + LIMIT);
});

test("branching self-references stay bounded", () => {
  const out = render("{{description}}", { character: { description: "A {{description}} {{description}}" } });
  expect(out.length).toBe(372161);
});

test("separate top-level field reads do not consume the limit", () => {
  expect(render("{{description}}".repeat(30), { character: { description: "{{char}}" } })).toBe("Character".repeat(30));
});
