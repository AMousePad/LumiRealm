import type {
  WorldInfoInterceptorEntryDTO,
  WorldInfoInterceptorPlacementDTO,
} from 'lumiverse-spindle-types';

import { convertCharacterBook } from '../core/charx/module.js';
import type { LumiWorldBookEntry } from '../core/lumiverse/types.js';
import { splitKeywords } from '../core/mappers/util.js';
import { readLoreDecorators } from '../core/mappers/lorebook-decorators.js';
import { mapLoreBook, mapLoreBookEntry, withLegacyProbability } from '../core/mappers/lorebook.js';
import {
  LEGACY_ENTRY_HASH_FIELDS_V1,
  computeEntrySourceHash,
  computeEntrySourceHashWithFields,
} from '../core/mappers/lorebook-hash.js';
import {
  loreBookSchema,
  type LoreBook,
} from '../core/schemas/lorebook.js';
import type { ActiveCard } from '../interpreter/dispatch.js';

interface RuntimeModuleIdentity {
  readonly resolvedId: string;
  readonly persistedHandles: ReadonlySet<string>;
  readonly aliases: ReadonlySet<string>;
}

export type RisuPresetPlacement = {
  readonly type: 'preset_block';
  readonly marker: 'char_description' | 'world_info_before' | 'postEverything';
  readonly side: 'before' | 'after';
  readonly prepend?: true;
  readonly last?: true;
  readonly shared?: true;
};

export function descriptionPlacement(side: 'before' | 'after'): RisuPresetPlacement {
  return { type: 'preset_block', marker: 'char_description', side, ...(side === 'before' ? { prepend: true } : {}) };
}

export function postEverythingPlacement(role: unknown): RisuPresetPlacement {
  return {
    type: 'preset_block', marker: 'postEverything', side: 'before', shared: true,
    ...(role === 'assistant' ? { last: true } : {}),
  };
}

type Placement = WorldInfoInterceptorPlacementDTO | RisuPresetPlacement;

interface RuntimeSourceRow {
  readonly placement: Placement | null;
  readonly sourceHashes: ReadonlySet<string>;
  readonly legacyProjection?: LumiWorldBookEntry;
}

interface RuntimeSourcePlan {
  readonly baseRows: ReadonlyMap<number, RuntimeSourceRow>;
  readonly moduleRows: ReadonlyMap<
    string,
    ReadonlyMap<number, RuntimeSourceRow>
  >;
  readonly moduleIdentities: readonly RuntimeModuleIdentity[];
  readonly attachedModuleIds: ReadonlySet<string>;
  readonly attachedWorldBooks: Readonly<Record<string, string>>;
  readonly attachedWorldBookIds: ReadonlySet<string>;
}

const planByActiveCard = new WeakMap<ActiveCard, RuntimeSourcePlan>();

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function arrayIndexOf(entry: WorldInfoInterceptorEntryDTO): number | null {
  const value = entry.extensions['_risu_array_index'];
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : null;
}

function moduleIdOf(entry: WorldInfoInterceptorEntryDTO): string | null {
  const value = entry.extensions['_risu_module_id'];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function matchesRuntimeSource(
  entry: WorldInfoInterceptorEntryDTO,
  sourceRow: RuntimeSourceRow,
  ownsPreset: boolean,
): boolean {
  const stored = entry.extensions['_risu_source_hash'];
  if (typeof stored !== 'string') return false;
  if (!sourceRow.sourceHashes.has(stored)) return false;
  const source = entry as unknown as Record<string, unknown>;
  if (stored === computeEntrySourceHash(source) ||
      stored === computeEntrySourceHashWithFields(source, LEGACY_ENTRY_HASH_FIELDS_V1)) return true;
  // Older hosts omitted exclude_greeting on insert, after the importer stamped it as true.
  return ownsPreset && source['exclude_greeting'] === false &&
    stored === computeEntrySourceHash({ ...source, exclude_greeting: true });
}

/**
 * Direct port of RisuAI's pre-v2 lore update used before decorator parsing.
 */
function migrateLegacyLoreContent(lore: LoreBook): string {
  const version = lore.bookVersion ?? 1;
  if (version >= 2) return lore.content;
  return withLegacyProbability(lore)
    .replace(/@@@?end/g, '@@depth 0')
    .replace(/\<(char|bot)\>/g, '{{char}}')
    .replace(/\<(user)\>/g, '{{user}}');
}

export function resolveRisuChatDepthPlacement(
  content: string,
  includePresetBlocks = false,
): Placement | null {
  const { position, depth, role } = readLoreDecorators(content);

  if (includePresetBlocks) {
    if (position === 'depth' && depth === 0) return postEverythingPlacement(role);
    if (position === 'before_desc') return descriptionPlacement('before');
    if (position === 'after_desc' || position === 'personality' || position === 'scenario') return descriptionPlacement('after');
  }
  if (position === 'depth' && depth > 0 && Number.isFinite(depth)) {
    return {
      type: 'chat_depth',
      role,
      depth,
      direction: 'from_start',
    };
  }
  if (position === 'depth' && depth === Number.POSITIVE_INFINITY) {
    return {
      type: 'chat_depth',
      role,
      depth: Number.MAX_SAFE_INTEGER,
      direction: 'from_start',
    };
  }
  if (position === 'reverse_depth') {
    return {
      type: 'chat_depth',
      role,
      // Negative reverse depths append. Positive infinity is represented by
      // the largest accepted integer and still resolves to the first boundary.
      depth: depth === Number.POSITIVE_INFINITY
        ? Number.MAX_SAFE_INTEGER
        : Math.max(0, depth),
      direction: 'from_end',
    };
  }
  return null;
}

function rowHashes(row: Record<string, unknown>): string[] {
  return [
    computeEntrySourceHash(row),
    computeEntrySourceHashWithFields(row, LEGACY_ENTRY_HASH_FIELDS_V1),
  ];
}

function hasLegacySeparator(lore: LoreBook): boolean {
  return lore.key.includes(';') || lore.secondkey.includes(';');
}

function skippedLeadingCommands(lore: LoreBook): boolean {
  return /^[^\n\S]*\n\s*@@/.test(lore.content);
}

// Earlier projections collapsed required key groups into the primary alternatives.
// Reconstruct the old stamp from the archive so a live edit never inherits its gates.
function legacyActivationHashes(lore: LoreBook, row: LumiWorldBookEntry): string[] {
  const hashes: string[] = [];
  if (hasLegacySeparator(lore)) {
    // Reproduce the old split for stamp verification only, including rows with collapsed additional keys.
    lore = { ...lore, key: splitKeywords(lore.key).join(','), secondkey: splitKeywords(lore.secondkey).join(',') };
    const old = mapLoreBookEntry(lore, row.world_book_id, new Map(), 0, () => row.id);
    row = { ...old, group_name: row.group_name };
    hashes.push(...rowHashes({ ...row }));
  }
  const extensions = { ...row.extensions };
  if (skippedLeadingCommands(lore)) {
    const plain = mapLoreBookEntry({ ...lore, content: '' }, row.world_book_id, new Map(), 0, () => row.id);
    hashes.push(...rowHashes({ ...plain, content: lore.content, group_name: row.group_name }));
  }
  for (const key of ['_risu_prior_probabilities', '_risu_recursive', '_risu_match_partial_word']) {
    if (extensions[key] === undefined) continue;
    delete extensions[key];
    hashes.push(...rowHashes({ ...row, extensions }));
  }
  const groups = extensions['_risu_additional_keys'] ?? (row.selective_logic === 2 ? [row.keysecondary] : []);
  if (!Array.isArray(groups) || (!groups.length && extensions['_risu_force_activate'] === undefined)) return hashes;
  if (extensions['_risu_force_activate'] === false) {
    hashes.push(...rowHashes({ ...row, extensions: { ...extensions, _risu_force_activate: true } }));
  }
  delete extensions['_risu_additional_keys'];
  delete extensions['_risu_force_activate'];
  delete extensions['_risu_depth_direction'];
  if (extensions['_risu_reverse_depth_note']) {
    extensions['_risu_reverse_depth_note'] = 'reverse_depth applied as Lumi position=4 depth=N. Risu counts from chat start, Lumi from end.';
  }
  return [...hashes, ...rowHashes({
    ...row, extensions, key: [...row.key, ...groups.flat()],
    keysecondary: splitKeywords(lore.secondkey), selective: lore.selective, selective_logic: 0,
  })];
}

// The direct importer ignored card options before the older mapper combined key groups.
function directCardHashes(lore: LoreBook, original: Record<string, unknown>): string[] {
  const options = record(original['extensions']);
  if (!lore.alwaysActive && !lore.useRegex && !hasLegacySeparator(lore) &&
      !skippedLeadingCommands(lore) && !Object.keys(options ?? {}).length) return [];
  const previous = loreBookSchema.parse({
    key: lore.key, secondkey: lore.secondkey, insertorder: lore.insertorder,
    id: typeof original['id'] === 'string' ? original['id'] : undefined,
    content: typeof original['content'] === 'string' ? original['content'] : '',
    comment: typeof original['comment'] === 'string' ? original['comment'] : lore.comment,
    mode: original['constant'] === true ? 'constant' : 'normal',
    alwaysActive: original['constant'] === true, selective: original['selective'] === true,
    extentions: typeof original['case_sensitive'] === 'boolean' ? { risu_case_sensitive: original['case_sensitive'] } : undefined,
  });
  const old = mapLoreBookEntry(previous, 'runtime-source', new Map(), 0, () => 'runtime-source');
  return [...rowHashes({ ...old }), ...legacyActivationHashes(previous, old)];
}

function buildModuleRows(
  rawRows: readonly unknown[],
  dropEmpty: boolean,
  originalEntries?: readonly unknown[],
): ReadonlyMap<number, RuntimeSourceRow> {
  const loreRows: LoreBook[] = [];
  const originals: (Record<string, unknown> | undefined)[] = [];
  for (const [index, raw] of rawRows.entries()) {
    const parsed = loreBookSchema.safeParse(raw);
    if (!parsed.success) continue;
    const lore = parsed.data;
    if (dropEmpty && lore.key.length === 0 && lore.content.length === 0) {
      continue;
    }
    loreRows.push(lore);
    if (originalEntries) originals.push(record(originalEntries[index]) ?? undefined);
  }

  const placements = loreRows.map((lore) =>
    resolveRisuChatDepthPlacement(migrateLegacyLoreContent(lore), true)
  );
  const hasActivationRules = (lore: LoreBook) =>
    lore.useRegex || hasLegacySeparator(lore) || skippedLeadingCommands(lore) ||
    /@@(?:additional_keys|activate|activate_only_after|exclude_keys(?:_all)?|match_(?:partial|full)_word|recursive|probability)\b/
      .test(withLegacyProbability(lore));
  if (!placements.some(Boolean) && !loreRows.some(hasActivationRules)) return new Map();

  const projected = mapLoreBook(loreRows, {
    worldBookId: 'runtime-source',
    now: () => 0,
    uuid: () => 'runtime-source',
  });
  const rows = new Map<number, RuntimeSourceRow>();
  for (let index = 0; index < loreRows.length; index++) {
    const placement = placements[index] ?? null;
    const row = projected[index]!;
    const lore = loreRows[index]!;
    const legacy = legacyActivationHashes(lore, row);
    const original = originals[index];
    if (original && (placement || hasActivationRules(lore))) legacy.push(...directCardHashes(lore, original));
    if (!placement && !legacy.length) continue;
    rows.set(index, {
      placement,
      sourceHashes: new Set([...rowHashes({ ...row }), ...legacy]),
      ...(legacy.length ? { legacyProjection: row } : {}),
    });
  }
  return rows;
}

function buildCharacterBookRows(
  characterBook: Readonly<Record<string, unknown>> | null,
): ReadonlyMap<number, RuntimeSourceRow> {
  const rawEntries = characterBook?.['entries'];
  if (!Array.isArray(rawEntries)) return new Map();
  const validEntries = rawEntries.filter((entry) => record(entry) !== null);
  return buildModuleRows(
    convertCharacterBook({ entries: validEntries }),
    false, validEntries,
  );
}

function buildModuleIdentities(
  active: ActiveCard,
  moduleRows: RuntimeSourcePlan['moduleRows'],
): RuntimeModuleIdentity[] {
  const identities: RuntimeModuleIdentity[] = [];
  const extra = record(active.card.risuPayload.extra);
  const encoded = record(extra?.['runtime_module_identities']);
  if (encoded) {
    for (const [resolvedId, rawIdentity] of Object.entries(encoded)) {
      const identity = record(rawIdentity);
      if (!identity) continue;
      identities.push({
        resolvedId,
        persistedHandles: new Set(
          stringArray(identity['persisted_handles']),
        ),
        aliases: new Set([
          resolvedId,
          ...stringArray(identity['aliases']),
          ...stringArray(identity['persisted_handles']),
        ]),
      });
    }
  }
  for (const moduleId of moduleRows.keys()) {
    if (identities.some((identity) => identity.resolvedId === moduleId)) {
      continue;
    }
    identities.push({
      resolvedId: moduleId,
      persistedHandles: new Set([moduleId]),
      aliases: new Set([moduleId]),
    });
  }
  return identities;
}

function buildRuntimeSourcePlan(active: ActiveCard): RuntimeSourcePlan {
  const sourceCard = record(active.lumirealm.source?.card);
  const cardData = record(sourceCard?.['data']) ?? sourceCard;
  const sourceModule = record(active.lumirealm.source?.module);
  const sourceModuleLore = sourceModule?.['lorebook'];
  const parsedBaseModuleRows = Array.isArray(sourceModuleLore)
    ? sourceModuleLore
      .map((row) => loreBookSchema.safeParse(row))
      .filter((parsed) => parsed.success)
      .map((parsed) => parsed.data)
    : [];
  const baseRows = Array.isArray(sourceModuleLore)
    ? buildModuleRows(parsedBaseModuleRows, false)
    : buildCharacterBookRows(record(cardData?.['character_book']));

  const extra = record(active.card.risuPayload.extra);
  const rawAttached = record(extra?.['runtime_module_lorebooks']);
  const moduleRows = new Map<
    string,
    ReadonlyMap<number, RuntimeSourceRow>
  >();
  if (rawAttached) {
    for (const [moduleId, rows] of Object.entries(rawAttached)) {
      if (!Array.isArray(rows)) continue;
      moduleRows.set(moduleId, buildModuleRows(rows, true));
    }
  }

  const attachedModuleIds = new Set(
    active.lumirealm.user_overrides.attached_module_ids ?? [],
  );
  const attachedWorldBooks =
    active.lumirealm.user_overrides.attached_module_world_books ?? {};
  return {
    baseRows,
    moduleRows,
    moduleIdentities: buildModuleIdentities(active, moduleRows),
    attachedModuleIds,
    attachedWorldBooks,
    attachedWorldBookIds: new Set(Object.values(attachedWorldBooks)),
  };
}

function sourcePlan(active: ActiveCard): RuntimeSourcePlan {
  const cached = planByActiveCard.get(active);
  if (cached) return cached;
  const built = buildRuntimeSourcePlan(active);
  planByActiveCard.set(active, built);
  return built;
}

function resolveModuleRows(
  plan: RuntimeSourcePlan,
  moduleId: string,
  worldBookId: string,
): ReadonlyMap<number, RuntimeSourceRow> | null {
  const matches = plan.moduleIdentities.filter((identity) => {
    if (!identity.aliases.has(moduleId)) return false;
    if (
      ![...identity.persistedHandles].some((handle) =>
        plan.attachedModuleIds.has(handle)
      )
    ) {
      return false;
    }
    return [...identity.aliases].some(
      (alias) => plan.attachedWorldBooks[alias] === worldBookId,
    );
  });
  if (matches.length !== 1) return null;
  return plan.moduleRows.get(matches[0]!.resolvedId) ?? null;
}

export function buildRisuWorldInfoOverrides(
  active: ActiveCard,
  entries: readonly WorldInfoInterceptorEntryDTO[],
  localLore: readonly unknown[] = [],
  ownsPreset = false,
) {
  const plan = sourcePlan(active);
  const recovered = new Map<string, LumiWorldBookEntry>();
  const placements = new Map<string, Placement>();
  const localRows = buildModuleRows(localLore, false);

  for (const entry of entries) {
    const local = entry.book_source === 'chat' && entry.extensions?._risu_chat_local === true;
    if (entry.book_source !== 'character' && !local) continue;
    const index = arrayIndexOf(entry);
    if (index === null) continue;
    const moduleId = moduleIdOf(entry);
    let sourceRow: RuntimeSourceRow | undefined;
    if (local) {
      sourceRow = localRows.get(index);
    } else if (moduleId !== null) {
      sourceRow = resolveModuleRows(
        plan,
        moduleId,
        entry.world_book_id,
      )?.get(index);
    } else if (!plan.attachedWorldBookIds.has(entry.world_book_id)) {
      sourceRow = plan.baseRows.get(index);
    }
    if (!sourceRow || !matchesRuntimeSource(entry, sourceRow, ownsPreset)) continue;
    if (sourceRow.placement && (ownsPreset || sourceRow.placement.type === 'chat_depth')) {
      placements.set(entry.id, sourceRow.placement);
    }
    const projection = sourceRow.legacyProjection;
    if (ownsPreset && projection && entry.extensions['_risu_source_hash'] !== projection.extensions['_risu_source_hash']) {
      recovered.set(entry.id, projection);
    }
  }

  return { placements, recovered };
}
