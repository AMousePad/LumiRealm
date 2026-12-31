import { expect, test } from "bun:test";
import { runPipeline, type RunPipelineInput } from "../../src/interpreter/evaluator/pipeline.js";

const render = (template: string, extra: Partial<RunPipelineInput> = {}): string => runPipeline({
  template, phase: "display", chatId: "", userName: "User", charName: "Character",
  character: {}, chat: { messages: [] }, variables: {}, currentMessageIndexOverride: -1, ...extra,
});

test.each(["{{dice}}", "{{hash}}", "{{xordecrypt}}", "{{codeblock}}", "{{file}}", "{{file::name}}"])("%s stays literal without its argument", (template) => {
  expect(render(template, { visualize: false })).toBe(template);
});

test("explicit empty arguments still evaluate", () => {
  expect(render("{{dice::}}|{{hash::}}|{{xordecrypt::}}|{{codeblock::}}|{{file::name::}}", { visualize: false }))
    .toBe("NaN|0000040||<pre><code></code></pre>|");
});
