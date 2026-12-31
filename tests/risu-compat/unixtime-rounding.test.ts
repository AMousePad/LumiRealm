import { expect, spyOn, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test("unixtime rounds to the nearest second", () => {
  const now = spyOn(Date, "now").mockReturnValue(1700000123700);
  try {
    expect(render("{{unixtime}}")).toBe("1700000124");
  } finally {
    now.mockRestore();
  }
});
