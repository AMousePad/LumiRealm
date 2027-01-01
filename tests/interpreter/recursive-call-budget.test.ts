import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

const LIMIT = "ERROR: Call stack limit reached";

test("unbounded recursive calls replace the whole output with the error", () => {
  expect(render("before{{#func f}}a{{call::f}}{{call::f}}{{/func}}{{call::f}}")).toBe(LIMIT);
});

test("bounded recursion runs past twenty levels", () => {
  const count = "{{#func f}}x{{#when::{{arg::1}}::>::1}}{{call::f::{{? {{arg::1}} - 1}}}}{{/when}}{{/func}}{{call::f::3000}}";
  expect(render(count)).toBe("x".repeat(3000));
});

test("sequential calls have no limit of their own", () => {
  expect(render("{{#func f}}x{{/func}}" + "{{call::f}}".repeat(500))).toBe("x".repeat(500));
});

test("output growth stops at the allocation limit", () => {
  const doubling = "{{settempvar::x::aaaaaaaaaa}}" + "{{settempvar::x::{{tempvar::x}}{{tempvar::x}}}}".repeat(40) + "{{tempvar::x}}";
  expect(render(doubling)).toBe("ERROR: Allocation limit reached");
  expect(render("{{length::{{range::[0,1,-1]}}}}")).toBe("ERROR: Allocation limit reached");
  expect(render("{{roll::1000000000000d6}}")).toBe("ERROR: Allocation limit reached");
});
