import { describe, expect, test } from "bun:test";
import { recordPresetToggleValues, presetToggleValues } from "../../../src/state/variables/preset-toggle-values.js";
import { createReadonlyResolver } from "../../../src/state/chat/readonly-resolver.js";
import "../../../src/risu-compat/handlers/index.js";

const CHAT = "chat-history";
const CHARACTER = "character-history";
const USER = "user-history";

function makeResolver() {
  const messages = [
    {
      id: "greeting",
      role: "assistant",
      content: "Stored greeting",
      send_date: 10,
      created_at: 10,
      name: "Alice",
    },
    {
      id: "u0",
      role: "user",
      content: "first user",
      send_date: 20,
      created_at: 20,
      name: "Bob",
    },
    {
      id: "a0",
      role: "assistant",
      content: "first answer",
      send_date: 30,
      created_at: 30,
      name: "Alice",
    },
    {
      id: "u1",
      role: "user",
      content: "second user",
      send_date: 40,
      created_at: 40,
      name: "Bob",
    },
    {
      id: "staged",
      role: "assistant",
      content: "",
      send_date: 50,
      created_at: 50,
      name: "Alice",
    },
  ];

  (globalThis as Record<string, unknown>).spindle = {
    userStorage: { getJson: async () => null },
    chat: {
      getMessages: async () => messages,
    },
    chats: {
      get: async () => ({
        id: CHAT,
        metadata: { activeGreetingIndex: 2 },
      }),
    },
    characters: {
      get: async () => ({
        id: CHARACTER,
        name: "Alice",
        first_mes: "Canonical greeting",
        alternate_greetings: ["Alternate one", "Alternate two"],
      }),
    },
    personas: {
      getActive: async () => ({ name: "Bob" }),
    },
  };

  return createReadonlyResolver({
    activeCardByChat: new Map(),
    getCachedSettingsSync: () => ({ legacyMediaFindings: false }) as never,
    modulesByNamespaceFromCard: () => null,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    errMsg: String,
  });
}

describe("readonly resolver Risu chat view", () => {
  test("lore selection uses the current preset toggle and defaults without changing the chat snapshot", async () => {
    const resolver = makeResolver();
    recordPresetToggleValues(CHAT, USER, "previous", { toggle_show: 0 });
    const select = (value: string) => resolver.resolveMany([
      "{{#if {{getglobalvar::toggle_show}}}}Shown{{/if}}", "{{getvar::mood}}",
    ], CHAT, CHARACTER, USER, { cbsContext: true,
      ownedPreset: { toggles: { toggle_show: value }, overrides: { toggle_show: value }, defaults: { mood: "calm" } },
    });
    expect(await select("1")).toEqual(["Shown", "calm"]);
    expect(presetToggleValues(CHAT, USER)).toEqual({ toggle_show: "0" });
    expect(await select("0")).toEqual(["", "calm"]);
    expect(await select("1")).toEqual(["Shown", "calm"]);
  });

  test("loadLoreBookV3Prompt uses the selected persona and author note when pricing lore", async () => {
    const resolver = makeResolver();
    const select = (personaText: string) => resolver.resolveMany([
      "{{persona}}", "{{user}}", "{{char}}", "{{authornote}}",
    ], CHAT, CHARACTER, USER, { cbsContext: true, ownedPreset: {
      toggles: {}, overrides: {}, defaults: {}, personaText, userName: "Kai", charName: "Guide",
      authorsNote: "{{user}} sees {{char}}",
    } });
    expect(await select("Reader {{user}}")).toEqual(["Reader Kai", "Kai", "Guide", "Kai sees Guide"]);
    expect(await select("")).toEqual(["", "Kai", "Guide", "Kai sees Guide"]);
  });

  test("loadLoreBookV3Prompt budgets the branch for the chosen model in each request", async () => {
    const resolver = makeResolver();
    const select = (model: string) => resolver.resolveMany([
      "{{#when::x{{model}}::isnot::x}}long long long{{:else}}OK{{/}}",
      "{{#when::x{{model}}::isnot::x}}OK{{:else}}long long long{{/}}",
    ], CHAT, CHARACTER, USER, { cbsContext: true, ownedPreset: { toggles: {}, overrides: {}, defaults: {}, model } });
    expect(await select("active")).toEqual(["long long long", "OK"]);
    expect(await select("")).toEqual(["OK", "long long long"]);
  });

  test("loadLoreBookV3Prompt budgets the selected jbtoggled branch on each request", async () => {
    const resolver = makeResolver();
    const long = "long ".repeat(60).trim();
    const select = (jailbreakToggle: boolean) => resolver.resolveMany([
      "{{#when::{{jbtoggled}}}}" + long + "{{:else}}X{{/}}",
      "{{#when::{{jbtoggled}}}}Y{{:else}}" + long + "{{/}}",
    ], CHAT, CHARACTER, USER, { cbsContext: true,
      ownedPreset: { toggles: {}, overrides: {}, defaults: {}, jailbreakToggle },
    });
    expect(await select(false)).toEqual(["X", long]);
    expect(await select(true)).toEqual([long, "Y"]);
    expect(await select(false)).toEqual(["X", long]);
  });

  test("lore uses saved preferences until the preset supplies an override", async () => {
    const resolver = makeResolver();
    (globalThis as any).spindle.userStorage.getJson = async () => ({ toggle_show: "1" });
    const select = (overrides: Record<string, string>) => resolver.resolveMany(
      ["{{getglobalvar::toggle_show}}"], CHAT, CHARACTER, USER, { cbsContext: true,
        ownedPreset: { toggles: { toggle_show: "0" }, overrides, defaults: {} },
      });
    expect(await select({})).toEqual(["1"]);
    expect(await select({ toggle_show: "0" })).toEqual(["0"]);
  });

  test("history macros receive the complete greeting-excluded chat", async () => {
    const resolver = makeResolver();

    expect(await resolver.resolveInWorker(
      "{{messagecount}}|{{lastmessageid}}|{{lastmessage}}|{{previouschatlog::0}}|{{previouschatlog::2}}|{{firstmsgindex}}",
      CHAT,
      CHARACTER,
      USER,
    )).toBe("3|2|second user|first user|second user|1");

    const historyRaw = await resolver.resolveInWorker(
      "{{history}}",
      CHAT,
      CHARACTER,
      USER,
    );
    const history = (JSON.parse(historyRaw) as string[]).map((item) => JSON.parse(item));
    expect(history).toEqual([
      { role: "char", data: "Stored greeting" },
      { role: "user", data: "first user", time: 20000, speaker: "Bob" },
      { role: "char", data: "first answer", time: 30000, speaker: "Alice" },
      { role: "user", data: "second user", time: 40000, speaker: "Bob" },
    ]);
  });
});
