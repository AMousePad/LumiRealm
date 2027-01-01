import { describe, test, expect } from "bun:test";
import { makeMockContext } from "../helpers/cbs/index.js";
import { registry } from "../../src/risu-compat/index.js";
import "../../src/risu-compat/handlers/index.js";

// Risu character asset queries: cbs.ts:1324 (emotionlist), 1340 (assetlist),
// 1356 (prefillsupported), 1487 (chardisplayasset).

function call(name: string, args: string[] = [], ctx = makeMockContext()): string {
  const reg = registry.get(name);
  if (!reg) throw new Error(`no handler registered for ${name}`);
  return reg.handler(ctx, args, "");
}

describe("emotionlist (cbs.ts:1324)", () => {
  test("lists emotion names", () => {
    const ctx = makeMockContext({
      character: {
        emotionImages: [
          { name: "happy", src: "a.png" },
          { name: "sad", src: "b.png" },
        ],
      } as any,
    });
    expect(call("emotionlist", [], ctx)).toBe('["happy","sad"]');
  });
  test("empty for no emotions", () => {
    expect(call("emotionlist")).toBe("[]");
  });
});

describe("assetlist (cbs.ts:1340)", () => {
  test("lists additional asset names", () => {
    const ctx = makeMockContext({
      character: {
        additionalAssets: [
          { name: "pic1", src: "a.png" },
          { name: "pic2", src: "b.png" },
        ],
      } as any,
    });
    expect(call("assetlist", [], ctx)).toBe('["pic1","pic2"]');
  });
  test("empty string for group characters", () => {
    const ctx = makeMockContext({
      character: { type: "group", additionalAssets: [{ name: "x", src: "x.png" }] } as any,
    });
    expect(call("assetlist", [], ctx)).toBe("");
  });
});

describe("prefillsupported (cbs.ts:1356)", () => {
  test.each([
    ["claude-opus-5", "0"], ["claude-opus-4-8", "0"], ["claude-opus-4-6", "0"], ["claude-sonnet-4-6", "0"], ["claude-haiku-5-5", "0"], ["claude-opus-4.6", "0"],
    ["claude-opus-4-5-20251101", "1"], ["claude-haiku-4-5-20251001", "1"], ["claude-opus-4-1-20250805", "1"], ["claude-sonnet-4-20250514", "1"],
    ["claude-3-7-sonnet-latest", "1"], ["claude-2.1", "1"], ["claude-instant-v1-100k", "1"], ["", "0"],
  ])("%s -> %s", (aiModel, expected) => {
    expect(call("prefillsupported", [], makeMockContext({ aiModel }))).toBe(expected);
  });
  test("claude model → '1'", () => {
    expect(call("prefillsupported", [], makeMockContext({ aiModel: "claude-opus-4" }))).toBe("1");
    expect(call("prefillsupported", [], makeMockContext({ aiModel: "claude-haiku" }))).toBe("1");
  });
  test("non-claude → '0'", () => {
    expect(call("prefillsupported", [], makeMockContext({ aiModel: "gpt-4" }))).toBe("0");
    expect(call("prefillsupported", [], makeMockContext({ aiModel: "" }))).toBe("0");
  });
});

describe("file (cbs.ts:970) — prompt-mode decode", () => {
  test("decodes base64 to UTF-8", () => {
    const b64 = Buffer.from("hello world", "utf-8").toString("base64");
    expect(call("file", ["greeting.txt", b64])).toBe("hello world");
  });
  test("empty content → ''", () => {
    expect(call("file", ["f.txt", ""])).toBe("");
  });
});

describe("chardisplayasset (cbs.ts:1487)", () => {
  test("off when prebuiltAssetCommand=false", () => {
    const ctx = makeMockContext({
      character: {
        prebuiltAssetCommand: false,
        additionalAssets: [{ name: "a", src: "a.png" }],
      } as any,
    });
    expect(call("chardisplayasset", [], ctx)).toBe("[]");
  });
  test("lists non-excluded asset names", () => {
    const ctx = makeMockContext({
      character: {
        prebuiltAssetCommand: true,
        additionalAssets: [
          { name: "a", src: "a.png" },
          { name: "b", src: "b.png" },
          { name: "c", src: "c.png" },
        ],
        prebuiltAssetExclude: ["b.png"],
      } as any,
    });
    const out = JSON.parse(call("chardisplayasset", [], ctx));
    expect(out).toEqual(["a", "c"]);
  });
});
