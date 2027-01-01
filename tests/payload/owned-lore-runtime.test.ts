import { describe, expect, test } from "bun:test";
import { evaluateOwnedGates, runOwnedLoreInterceptor, type OwnedLoreEntry } from "../../src/payload/owned-lore-runtime.js";

const entry = (values: Partial<OwnedLoreEntry>): OwnedLoreEntry => ({
  id: "e1", disabled: false, comment: "", key: [], keysecondary: [], content: "", storedContent: values.content ?? "",
  priority: 100, extensions: {}, hostKeyScan: true, ...values,
});
const ctx = (values: Partial<Parameters<typeof runOwnedLoreInterceptor>[0]>): Parameters<typeof runOwnedLoreInterceptor>[0] => ({
  entries: [], messages: [], chatTurn: 0, chatMetadata: {}, ownsPreset: true, ...values,
});

describe("lore runtime for presets that LumiRealm owns", () => {
  test("owned sticky switches override timing gates in declaration order", () => {
    const chat = ctx({ messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }], chatMetadata: { chat_variables: {
      __internal_ka_e1: "true", __internal_da_e1: "true",
    } } });
    const keep = "@@keep_activate_after_match\n";
    const stop = "@@dont_activate_after_match\n";
    const gate = "@@activate_only_every 2\n";
    const evaluate = (content: string) => evaluateOwnedGates(entry({ key: ["dragon"], content }), chat);
    for (const source of [gate + keep, keep + gate, stop + keep + gate]) {
      expect(evaluate(source)).toMatchObject({ keep: true, force: true });
    }
    expect(evaluate(keep + stop + gate).keep).toBe(false);
    expect(evaluate(gate).keep).toBe(false);
  });

  test("only suspended decorators enable fallback positions and gates", () => {
    const r = runOwnedLoreInterceptor(ctx({
      entries: [
        entry({ id: "normal", content: "@@role system\n@@@position pt_skip\nPlain" }),
        entry({ id: "future", content: "@@unknown\n@@@position pt_alt\n@@@position pt_skip\nAlt" }),
        entry({ id: "role", content: "@@role invalid\n@@@position pt_role\nRole" }),
        entry({ id: "gate", content: "@@position pt_gate\n@@role user\n@@@exclude_keys dragon\nGate" }),
      ],
      messages: [{ role: "user", content: "dragon" }],
    }));
    expect(r.disabled).toEqual([]);
    expect(r.mutated).toContainEqual({ entryId: "normal", content: "Plain" });
    expect(r.mutated).toContainEqual({ entryId: "future", slotName: "alt", content: "Alt" });
    expect(r.mutated).toContainEqual({ entryId: "role", slotName: "role", content: "Role" });
    expect(r.mutated).toContainEqual({ entryId: "gate", slotName: "gate", content: "Gate" });
  });
  test("owned inject_at stays in selection without queuing a post-assembly rewrite", () => {
    const r = runOwnedLoreInterceptor(ctx({ entries: [
      entry({ id: "editor", key: ["dragon"], content: "@@position pt_dual\n@@inject_at main\n@@inject_replace OLD\nNEW" }),
    ] }));
    expect(r.disabled).toEqual([]);
    expect(r.mutated).toEqual([{
      entryId: "editor", slotName: "dual", content: "NEW",
      ownerData: { injectAt: "main", operation: "replace", param: "OLD" },
    }]);
  });

  test("owned inject_lore waits for the host to select and budget both entries", () => {
    const r = runOwnedLoreInterceptor(ctx({ entries: [
      entry({ id: "slot", comment: "A", content: "@@position pt_hero\nBase" }),
      entry({ id: "edit", key: ["dragon"], content: "@@position pt_hidden\n@@inject_lore A\n@@inject_prepend\nExtra" }),
    ] }));
    expect(r.disabled).toEqual([]);
    expect(r.mutated).toContainEqual({ entryId: "slot", slotName: "hero", content: "Base" });
    expect(r.mutated).toContainEqual({
      entryId: "edit", content: "Extra", ownerData: { injectLore: "A", operation: "prepend", param: "" },
    });
  });

  test("only entries written in Lumiverse have their key rules checked here", () => {
    const entries = [true, false].map((hostKeyScan) => entry({
      id: String(hostKeyScan), hostKeyScan, key: ["dragon"], content: "@@additional_keys castle\n@@exclude_keys moon\nBody",
    }));
    const run = (content: string) => runOwnedLoreInterceptor(ctx({ entries, messages: [{ role: "user", content }] })).disabled;
    expect(run("dragon")).toEqual(["false"]);
    expect(run("dragon castle")).toEqual([]);
    expect(run("dragon castle moon")).toEqual(["false"]);
  });
});
