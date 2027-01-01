import type { LumiWorldBookEntry } from "../lumiverse/types.js";
import type { LoreBook } from "../schemas/lorebook.js";
import { parseDecorators, serializeDecorator } from "./lorebook-decorators.js";
import { mapLoreBookEntry } from "./lorebook.js";
import { splitKeywords } from "./util.js";

const ADDED_FLAGS = [
  "_risu_prior_probabilities", "_risu_recursive", "_risu_match_partial_word",
  "_risu_force_activate", "_risu_description_side", "_risu_depth_direction",
] as const;
const RELEASED_REVERSE_NOTE =
  "reverse_depth applied as Lumi position=4 depth=N. Risu counts from chat start, Lumi from end.";
const SKIPPED_COMMANDS = /^[^\n\S]*\n\s*@@/;

/** The rows earlier versions stored for the same source entry. Their stamps show whether a stored row is unedited. */
export function releasedLoreRows(lore: LoreBook, groupName: string): LumiWorldBookEntry[] {
  const project = (source: LoreBook): LumiWorldBookEntry => {
    const row = mapLoreBookEntry(source, "released", new Map(), 0, () => "released");
    const extensions = { ...row.extensions };
    for (const flag of ADDED_FLAGS) delete extensions[flag];
    if (extensions["_risu_reverse_depth_note"]) extensions["_risu_reverse_depth_note"] = RELEASED_REVERSE_NOTE;
    return { ...row, extensions, group_name: groupName };
  };
  const { decorators, remainingContent } = parseDecorators(lore.content);
  const additional = decorators.filter((d) => d.name === "additional_keys");
  const commandsSkipped = SKIPPED_COMMANDS.test(lore.content);
  const base = project(lore);
  const percent = lore.activationPercent ?? null;
  const authored = decorators.some((d) => d.name === "probability");
  const common: LumiWorldBookEntry = {
    ...base,
    key: splitKeywords(lore.key),
    keysecondary: splitKeywords(lore.secondkey),
    ...(percent !== null && !authored ? { probability: percent, use_probability: true } : {}),
  };
  const withoutAdditional = (): string => {
    if (!additional.length || decorators.some((d) => d.isFallback)) return base.content;
    const kept = parseDecorators(base.content).decorators.filter((d) => d.name !== "additional_keys").map(serializeDecorator);
    return [...kept, ...(remainingContent ? [remainingContent] : [])].join("\n");
  };
  const constant = common.constant || lore.mode === "constant";
  const rows: LumiWorldBookEntry[] = [
    base,
    common,
    {
      ...common, constant, selective_logic: 0, content: withoutAdditional(),
      key: [...common.key, ...additional.flatMap((d) => d.args)],
    },
  ];
  if (commandsSkipped) {
    const plain = project({ ...lore, content: "" });
    rows.push({ ...plain, key: common.key, keysecondary: common.keysecondary, constant: plain.constant || lore.mode === "constant",
      probability: percent ?? 100, use_probability: percent !== null, selective_logic: 0, content: lore.content });
  }
  return rows;
}
