import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const assets = (names: string[]) => ({
  character: { additionalAssets: Object.fromEntries(names.map((name) => [name, { imageIds: [name], ext: "png" }])) },
});
const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test("closest asset lookup ignores the punctuation range Risu strips", () => {
  expect(render("{{raw::pose1}}", assets(["pose2", "pose(1)"]))).toBe("/api/v1/images/pose(1)");
  expect(render("{{raw::dress (red), (long) 'v2'}}", assets(["dress_red_long_v2"]))).toBe("/api/v1/images/dress_red_long_v2");
});

test("closest asset lookup strips stacked extensions", () => {
  expect(render("{{raw::theme.mp3.webp}}", assets(["thememp3x", "theme"]))).toBe("/api/v1/images/theme");
});
