// Inverse of `mapRegex`, used only by the exporter.
//
// The forward mapping is not invertible: one Risu script can expand to three
// Lumi rows (the `@@inject` sentinel triple), `@@emo` / `@@repeat_back` emit no
// rows at all, and display-target replacements pass through island-merge,
// iframe policy, sanitizer normalisation and SVG placeholder substitution.
//
// So the source script stays authoritative and only edits that survive the
// round trip are overlaid. Anything else is reported, never silently dropped:
// `lumirealm.json` carries the live rows verbatim, so our own reimport is
// lossless regardless of what card.json can express.

import { mapRegex, TRANSFORMED_FLAG } from "../mappers/regex.js";
import { SvgIndexer, extractAndReplaceSvgs } from "../svg-rasterize.js";
import type { CustomScript } from "../schemas/customscript.js";

export interface LiveRegexRow {
  readonly name?: unknown;
  readonly find_regex?: unknown;
  readonly replace_string?: unknown;
  readonly flags?: unknown;
  readonly disabled?: unknown;
  readonly sort_order?: unknown;
  readonly metadata?: unknown;
}

interface RisuMeta {
  readonly phase?: unknown;
  readonly origin?: unknown;
  readonly order_index?: unknown;
  readonly at_action?: unknown;
  readonly flag_actions?: unknown;
  readonly order_flag?: unknown;
  readonly source_type?: unknown;
  readonly module_id?: unknown;
  readonly imported_regex?: unknown;
}

// `@@inject` / `@@move_*` wrap their match in PUA sentinels whose hash derives
// from a generated uuid, so a re-projection never reproduces the stored row's
// hash. Comparing raw would mark every such rule "edited" and then export the
// sentinels themselves into the card, leaking internal machinery.
const SENTINEL_RE = /[][0-9a-z]{0,8}[]/g;

function desentinel(s: string): string {
  return s.replace(SENTINEL_RE, '');
}

function risuMeta(row: LiveRegexRow): RisuMeta | null {
  const m = row.metadata;
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const r = (m as Record<string, unknown>)["_risu"];
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  return r as RisuMeta;
}

function regexSourceIndex(row: LiveRegexRow): number | null {
  const idx = risuMeta(row)?.order_index;
  return typeof idx === "number" ? idx : null;
}

/** Rows the forward mapping synthesized alongside a primary row. They carry the
 *  same order_index but must never be projected back as their own script. */
function isSynthetic(row: LiveRegexRow): boolean {
  const name = typeof row.name === "string" ? row.name : "";
  return name.endsWith("__display_strip")
    || name.endsWith("__prompt_strip")
    || name.endsWith("__move_top_apply")
    || name.endsWith("__move_bottom_apply");
}

interface RegexDivergence {
  readonly sourceIndex: number;
  readonly comment: string;
  readonly reason: string;
}

export interface RegexReconcileResult {
  readonly scripts: readonly CustomScript[];
  readonly removed: number;
  readonly edited: number;
  /** Standalone-imported rows appended after the card's own scripts. */
  readonly imported: number;
  /** Edits that card.json / module.risum cannot represent. Sidecar-only. */
  readonly divergences: readonly RegexDivergence[];
}

/** Rows from `Import -> Regex` targeted at this character. They carry their own
 *  `order_index` from their own import batch, which collides with the card's
 *  source indices, so they must never take part in source matching. */
function isStandaloneImport(row: LiveRegexRow): boolean {
  return risuMeta(row)?.imported_regex === true;
}

function toCustomScript(row: LiveRegexRow): CustomScript {
  const meta = risuMeta(row);
  const phase = typeof meta?.phase === "string" ? meta.phase : "editdisplay";
  const moves = meta?.at_action === "move_top" || meta?.at_action === "move_bottom";
  const tags = [
    ...(Array.isArray(meta?.flag_actions) ? meta.flag_actions : []),
    ...(typeof meta?.order_flag === "number" ? [`order ${meta.order_flag}`] : []),
  ];
  return {
    comment: typeof row.name === "string" ? row.name : "",
    in: String(row.find_regex ?? ""),
    out: `${moves ? `@@${meta.at_action} ` : ""}${String(row.replace_string ?? "")}`,
    type: row.disabled === true ? "disabled" : phase,
    flag: `${tags.length > 0 ? `<${tags.join(",")}>` : ""}${typeof row.flags === "string" ? row.flags : "g"}`,
    ableFlag: true,
  } as unknown as CustomScript;
}

export function reconcileRegexScripts(
  sourceScripts: readonly CustomScript[],
  liveRows: readonly LiveRegexRow[],
  characterId: string,
  uuid: () => string,
): RegexReconcileResult {
  const raw = mapRegex(sourceScripts, {
    characterId,
    uuid,
    now: () => 0,
    origin: "module",
  });
  // The importer runs the SVG pass AFTER mapRegex, so comparing against bare
  // mapRegex output marks every SVG-bearing rule as edited. Replay it here in
  // the same order so the indexer assigns the same markers.
  const svgIndexer = new SvgIndexer();
  const projected = {
    ...raw,
    rows: raw.rows.map((row) => {
      const rs = row.replace_string;
      if (!rs || rs.indexOf("<svg") < 0) return row;
      const r = extractAndReplaceSvgs(rs, svgIndexer);
      return r.rewritten === rs ? row : { ...row, replace_string: r.rewritten };
    }),
  };

  const projectedByIndex = new Map<number, LiveRegexRow[]>();
  for (const row of projected.rows) {
    const idx = regexSourceIndex(row as unknown as LiveRegexRow);
    if (idx === null) continue;
    const list = projectedByIndex.get(idx) ?? [];
    list.push(row as unknown as LiveRegexRow);
    projectedByIndex.set(idx, list);
  }
  const standalone = liveRows.filter(isStandaloneImport);
  const liveByIndex = new Map<number, LiveRegexRow[]>();
  for (const row of liveRows) {
    if (isStandaloneImport(row)) continue;
    const idx = regexSourceIndex(row);
    if (idx === null) continue;
    const list = liveByIndex.get(idx) ?? [];
    list.push(row);
    liveByIndex.set(idx, list);
  }

  // @@emo / @@repeat_back run from payload.at_actions and never produce a Lumi
  // row, so absence is expected rather than a user deletion.
  const runtimeOnly = new Set<number>();
  for (const skipped of projected.skipped) runtimeOnly.add(skipped.index);

  const out: CustomScript[] = [];
  const divergences: RegexDivergence[] = [];
  let removed = 0;
  let edited = 0;

  for (let i = 0; i < sourceScripts.length; i++) {
    const source = sourceScripts[i]!;
    if (runtimeOnly.has(i)) {
      out.push(source);
      continue;
    }
    const live = (liveByIndex.get(i) ?? []).filter((r) => !isSynthetic(r));
    if (live.length === 0) {
      removed += 1;
      continue;
    }
    const primaryLive = live[0]!;
    const primaryProjected = (projectedByIndex.get(i) ?? []).filter((r) => !isSynthetic(r))[0];
    if (!primaryProjected) {
      out.push(source);
      continue;
    }

    const liveFind = desentinel(String(primaryLive.find_regex ?? ""));
    const liveRepl = desentinel(String(primaryLive.replace_string ?? ""));
    const projFind = desentinel(String(primaryProjected.find_regex ?? ""));
    const projRepl = desentinel(String(primaryProjected.replace_string ?? ""));
    const findChanged = liveFind !== projFind;
    const replaceChanged = liveRepl !== projRepl;
    const flagsChanged = String(primaryLive.flags ?? "") !== String(primaryProjected.flags ?? "");
    const nameChanged = String(primaryLive.name ?? "") !== String(primaryProjected.name ?? "");
    const disabledChanged = primaryLive.disabled === true && primaryProjected.disabled !== true;
    const reEnabled = primaryLive.disabled === false && primaryProjected.disabled === true;

    if (!findChanged && !replaceChanged && !flagsChanged && !nameChanged
        && !disabledChanged && !reEnabled) {
      out.push(source);
      continue;
    }
    edited += 1;

    const next: Record<string, unknown> = { ...source };
    if (findChanged) next["in"] = liveFind;
    // Live wins unconditionally. The import transform is not reversible for
    // display targets, so the exported `out` can carry island wrappers and
    // resolved asset URLs, but keeping the stale source would silently discard
    // the user's edit, which is the whole point of exporting.
    if (replaceChanged) {
      // mapRegex strips only the move prefixes, every other @@-action stays in the live row.
      const prefix = /^@@move_(?:top|bottom) /.exec(String(source.out ?? ""))?.[0];
      next["out"] = prefix ? `${prefix}${liveRepl}` : liveRepl;
      // Marks the value as post-transform so reimport does not rewrite it again.
      next[TRANSFORMED_FLAG] = true;
    }
    if (flagsChanged) {
      // Row flags carry no Risu meta tags, and Risu ignores `flag` unless ableFlag is set.
      const meta = source.ableFlag ? String(source.flag ?? "").match(/<[^>]*>/g)?.join("") ?? "" : "";
      next["flag"] = `${meta}${String(primaryLive.flags ?? "")}`;
      next["ableFlag"] = true;
    }
    if (nameChanged) next["comment"] = String(primaryLive.name ?? "");

    const meta = risuMeta(primaryLive);
    if (disabledChanged) next["type"] = "disabled";
    else if (reEnabled && typeof meta?.phase === "string" && meta.phase !== "disabled") {
      next["type"] = meta.phase;
    }

    if (replaceChanged) {
      const reversible = String(primaryProjected.replace_string ?? "")
        === String(source.out ?? "").replaceAll("$n", "\n");
      if (!reversible) {
        divergences.push({
          sourceIndex: i,
          comment: source.comment ?? "",
          reason: "edited replace_string exported as-is; import-time display rewrites are baked in",
        });
      }
    }

    out.push(next as unknown as CustomScript);
  }

  // Appended, never interleaved: they have no source position to sort against.
  for (const row of standalone) {
    if (isSynthetic(row)) continue;
    out.push(toCustomScript(row));
  }

  return { scripts: out, removed, edited, imported: standalone.length, divergences };
}
