import { describe, test, expect } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { translateCharx } from "../../src/core/pipeline/translate.js";
import { readCharx, type CharxBundle } from "../../src/core/charx/reader.js";
import { buildAssetIndexes } from "../../src/payload/asset-index.js";
import { parseScriptstateDefaults } from "../../src/core/pipeline/risu-payload.js";
import { extractGlobalFontDeclarations } from "../../src/core/mappers/font-hoist.js";
import type { LumiBundle } from "../../src/core/pipeline/types.js";
import { listLibraryCards } from "../helpers/local-library.js";

interface Violation {
  readonly card: string;
  readonly detail: string;
}

function loadKnownMalformedPaths(): ReadonlySet<string> {
  const file = join(import.meta.dir, "..", "local_library", "known-malformed.txt");
  if (!existsSync(file)) return new Set();
  return new Set(
    readFileSync(file, "utf-8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#")),
  );
}
const KNOWN_MALFORMED_PATHS: ReadonlySet<string> = loadKnownMalformedPaths();

const violations = {
  assetNameCase: [] as Violation[],
  emotionNameCase: [] as Violation[],
  assetPathPresence: [] as Violation[],
  emotionPathPresence: [] as Violation[],
  bgHtmlRoundtrip: [] as Violation[],
  virtualscriptRoundtrip: [] as Violation[],
  utilityBot: [] as Violation[],
  scriptDefaults: [] as Violation[],
  luaLength: [] as Violation[],
  luaAlignment: [] as Violation[],
  charName: [] as Violation[],
  altGreetingsLength: [] as Violation[],
  tagsLength: [] as Violation[],
};
let analyzedCount = 0;
let totalCount = 0;
let translateFailureCount = 0;

function getRisuai(raw: CharxBundle): Record<string, unknown> {
  const data = (raw.card as { data?: Record<string, unknown> } | null)?.data;
  if (!data || typeof data !== "object") return {};
  const ext = data["extensions"] as Record<string, unknown> | undefined;
  const r = ext?.["risuai"];
  return (r && typeof r === "object" && !Array.isArray(r))
    ? (r as Record<string, unknown>)
    : {};
}

function getDataField<T = unknown>(raw: CharxBundle, key: string): T | undefined {
  const data = (raw.card as { data?: Record<string, unknown> } | null)?.data;
  return data?.[key] as T | undefined;
}

function reportFirstFew(label: string, list: readonly Violation[]): void {
  if (list.length === 0) return;
  console.log(`[invariant.${label}] ${list.length} card(s) violate, first 5:`);
  for (const v of list.slice(0, 5)) {
    console.log(`  ${v.card}: ${v.detail}`);
  }
}

function runInvariants(cardName: string, raw: CharxBundle, bundle: LumiBundle): void {
  const payload = bundle.risuPayload;
  if (!payload) return;
  const risuai = getRisuai(raw);

  if (payload.additional_assets.length > 0) {
    const uploads: Record<string, string> = {};
    payload.additional_assets.forEach((a, i) => { uploads[a.path] = `img-${i}`; });
    const built = buildAssetIndexes(payload, uploads);
    const seen = new Set(Object.keys(built.assetIndex));
    for (const a of payload.additional_assets) {
      if (!seen.has(a.name)) {
        violations.assetNameCase.push({
          card: cardName,
          detail: `asset name ${JSON.stringify(a.name)} missing from index keys (would break card-author equal-checks against {{assetlist}})`,
        });
        break;
      }
    }
  }

  if (payload.emotion_images.length > 0) {
    const uploads: Record<string, string> = {};
    payload.emotion_images.forEach((a, i) => { uploads[a.path] = `img-${i}`; });
    const built = buildAssetIndexes(payload, uploads);
    const seen = new Set(Object.keys(built.emotionIndex));
    for (const a of payload.emotion_images) {
      if (!seen.has(a.name)) {
        violations.emotionNameCase.push({
          card: cardName,
          detail: `emotion name ${JSON.stringify(a.name)} missing from emotion_index keys`,
        });
        break;
      }
    }
  }

  if (!KNOWN_MALFORMED_PATHS.has(cardName)) {
    for (const a of payload.additional_assets) {
      if (!bundle.assets.has(a.path)) {
        violations.assetPathPresence.push({
          card: cardName,
          detail: `path ${JSON.stringify(a.path)} referenced in additional_assets[] but absent from bundle.assets`,
        });
        break;
      }
    }
  }

  for (const a of payload.emotion_images) {
    if (!bundle.assets.has(a.path)) {
      violations.emotionPathPresence.push({
        card: cardName,
        detail: `path ${JSON.stringify(a.path)} referenced in emotion_images[] but absent from bundle.assets`,
      });
      break;
    }
  }

  {
    const expected = typeof risuai["backgroundHTML"] === "string" && risuai["backgroundHTML"].length > 0
      ? (risuai["backgroundHTML"] as string)
      : null;
    const regexReplaceStrings = bundle.regexScripts.map((r) => r.replace_string ?? "");
    const hoistsFonts = extractGlobalFontDeclarations(regexReplaceStrings).length > 0;
    const hasInlineSvg = expected !== null && expected.indexOf("<svg") >= 0;
    const transformsBgHtml = hoistsFonts || hasInlineSvg;
    if (!transformsBgHtml && payload.background_html !== expected) {
      violations.bgHtmlRoundtrip.push({
        card: cardName,
        detail: `expected ${expected === null ? "null" : `${expected.length}-char string`}, got ${payload.background_html === null ? "null" : `${payload.background_html.length}-char string`}`,
      });
    }
  }

  {
    const expected = typeof risuai["virtualscript"] === "string"
      ? (risuai["virtualscript"] as string)
      : null;
    if (payload.virtualscript !== expected) {
      violations.virtualscriptRoundtrip.push({
        card: cardName,
        detail: `expected ${expected === null ? "null" : `${expected.length}-char string`}, got ${payload.virtualscript === null ? "null" : `${payload.virtualscript.length}-char string`}`,
      });
    }
  }

  {
    const expected = risuai["utilityBot"] === true;
    if (payload.utility_bot !== expected) {
      violations.utilityBot.push({
        card: cardName,
        detail: `expected ${expected}, got ${payload.utility_bot}`,
      });
    }
  }

  {
    const v = risuai["defaultVariables"];
    const rawText = typeof v === "string" ? v : null;
    const expected = parseScriptstateDefaults(rawText);
    const expKeys = Object.keys(expected).sort();
    const actKeys = Object.keys(payload.scriptstate_defaults).sort();
    let mismatch = expKeys.length !== actKeys.length;
    if (!mismatch) {
      for (let i = 0; i < expKeys.length; i++) {
        if (expKeys[i] !== actKeys[i] || expected[expKeys[i]!] !== payload.scriptstate_defaults[expKeys[i]!]) {
          mismatch = true;
          break;
        }
      }
    }
    if (mismatch) {
      violations.scriptDefaults.push({
        card: cardName,
        detail: `expected ${expKeys.length} keys, got ${actKeys.length}`,
      });
    }
  }

  if (payload.lua_scripts.length !== payload.triggers.length) {
    violations.luaLength.push({
      card: cardName,
      detail: `lua_scripts.length=${payload.lua_scripts.length} ≠ triggers.length=${payload.triggers.length}`,
    });
  }

  {
    const n = Math.min(payload.triggers.length, payload.lua_scripts.length);
    for (let i = 0; i < n; i++) {
      const trig = payload.triggers[i] as { effect?: Array<{ type?: string; code?: string }> };
      const hasNonEmptyLua = Array.isArray(trig.effect) && trig.effect.some(
        (e) => e?.type === "triggerlua" && typeof e.code === "string" && e.code.length > 0,
      );
      const luaSlot = payload.lua_scripts[i] ?? "";
      const luaPresent = luaSlot.length > 0;
      if (hasNonEmptyLua !== luaPresent) {
        violations.luaAlignment.push({
          card: cardName,
          detail: `trigger[${i}]: hasNonEmptyTriggerLua=${hasNonEmptyLua} but lua_scripts[${i}].length=${luaSlot.length}`,
        });
        break;
      }
    }
  }

  {
    const expected = getDataField<string>(raw, "name");
    if (typeof expected === "string" && bundle.character.name !== expected) {
      violations.charName.push({
        card: cardName,
        detail: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(bundle.character.name)}`,
      });
    }
  }

  {
    const expected = getDataField<unknown[]>(raw, "alternate_greetings");
    if (Array.isArray(expected) && bundle.character.alternate_greetings.length !== expected.length) {
      violations.altGreetingsLength.push({
        card: cardName,
        detail: `expected ${expected.length}, got ${bundle.character.alternate_greetings.length}`,
      });
    }
  }

  {
    const expected = getDataField<unknown[]>(raw, "tags");
    if (Array.isArray(expected) && bundle.character.tags.length !== expected.length) {
      violations.tagsLength.push({
        card: cardName,
        detail: `expected ${expected.length}, got ${bundle.character.tags.length}`,
      });
    }
  }
}

function progress(current: number, total: number, label: string): void {
  const isTty = (process.stderr as { isTTY?: boolean }).isTTY === true;
  if (isTty) {
    const pct = Math.floor((current / total) * 100);
    const barLen = 30;
    const filled = Math.floor((current / total) * barLen);
    const bar = "█".repeat(filled) + "░".repeat(barLen - filled);
    const trimmed = label.length > 38 ? label.slice(0, 35) + "..." : label;
    const line = `[${bar}] ${current}/${total} (${pct}%) ${trimmed.padEnd(38)}`;
    process.stderr.write(`\r${line}`);
    if (current === total) process.stderr.write("\n");
  } else if (current % 50 === 0 || current === total) {
    process.stderr.write(`[invariants] ${current}/${total}\n`);
  }
}

function walkCorpus(): void {
  const paths = listLibraryCards();
  totalCount = paths.length;
  if (paths.length === 0) return;
  process.stderr.write(`[invariants] walking corpus (${paths.length} cards)...\n`);
  let processed = 0;
  for (const path of paths) {
    const f = path.replace(/\\/g, "/").split("/").pop() ?? path;
    processed++;
    progress(processed, paths.length, f);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(readFileSync(path));
    } catch {
      continue;
    }
    let raw: CharxBundle | null = null;
    let bundle: LumiBundle | null = null;
    try {
      raw = readCharx(bytes);
      bundle = translateCharx(bytes, { mode: "full" });
    } catch {
      translateFailureCount++;
      continue;
    }
    analyzedCount++;
    runInvariants(f, raw, bundle);
  }
  process.stderr.write(`[invariants] done — analyzed ${analyzedCount}, failed ${translateFailureCount}\n`);
}

walkCorpus();

describe("import-time cross-surface invariants", () => {
  if (analyzedCount === 0) {
    test.skip("no corpus available", () => {});
    return;
  }

  test("asset_index keys preserve author-case from additional_assets[].name", () => {
    reportFirstFew("asset-name-case", violations.assetNameCase);
    expect(violations.assetNameCase).toEqual([]);
  });

  test("emotion_index keys preserve author-case from emotion_images[].name", () => {
    reportFirstFew("emotion-name-case", violations.emotionNameCase);
    expect(violations.emotionNameCase).toEqual([]);
  });

  test("additional_assets[].path always present in bundle.assets", () => {
    reportFirstFew("asset-path-presence", violations.assetPathPresence);
    expect(violations.assetPathPresence).toEqual([]);
  });

  test("emotion_images[].path always present in bundle.assets", () => {
    reportFirstFew("emotion-path-presence", violations.emotionPathPresence);
    expect(violations.emotionPathPresence).toEqual([]);
  });

  test("risuPayload.background_html preserves nonempty source content and represents empty content as null", () => {
    reportFirstFew("bg-html-roundtrip", violations.bgHtmlRoundtrip);
    expect(violations.bgHtmlRoundtrip).toEqual([]);
  });

  test("risuPayload.virtualscript byte-identical to data.extensions.risuai.virtualscript", () => {
    reportFirstFew("virtualscript-roundtrip", violations.virtualscriptRoundtrip);
    expect(violations.virtualscriptRoundtrip).toEqual([]);
  });

  test("risuPayload.utility_bot reflects data.extensions.risuai.utilityBot", () => {
    reportFirstFew("utility-bot", violations.utilityBot);
    expect(violations.utilityBot).toEqual([]);
  });

  test("scriptstate_defaults equals parseScriptstateDefaults(defaultVariables)", () => {
    reportFirstFew("script-defaults-roundtrip", violations.scriptDefaults);
    expect(violations.scriptDefaults).toEqual([]);
  });

  test("lua_scripts.length === triggers.length (parallel-array invariant)", () => {
    reportFirstFew("lua-length", violations.luaLength);
    expect(violations.luaLength).toEqual([]);
  });

  test("lua_scripts[i] non-empty iff triggers[i] has a triggerlua effect", () => {
    reportFirstFew("lua-alignment", violations.luaAlignment);
    expect(violations.luaAlignment).toEqual([]);
  });

  test("LumiCharacter.name === card.data.name verbatim", () => {
    reportFirstFew("char-name", violations.charName);
    expect(violations.charName).toEqual([]);
  });

  test("LumiCharacter.alternate_greetings.length === card.data.alternate_greetings.length", () => {
    reportFirstFew("alt-greetings-length", violations.altGreetingsLength);
    expect(violations.altGreetingsLength).toEqual([]);
  });

  test("LumiCharacter.tags.length === card.data.tags.length", () => {
    reportFirstFew("tags-length", violations.tagsLength);
    expect(violations.tagsLength).toEqual([]);
  });

  test("(diagnostic) reports analysis coverage", () => {
    console.log(`[invariants] analyzed ${analyzedCount}/${totalCount} corpus cards (translate failures: ${translateFailureCount})`);
    expect(analyzedCount).toBeGreaterThan(0);
  });
});
