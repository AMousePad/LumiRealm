import type {
  PromptBlockDTO,
  PromptBlockSnapshotDTO,
  UserPresetDTO,
  UserPresetUpdateDTO,
} from 'lumiverse-spindle-types';
import { TranslationError } from '../core/errors.js';
import { restoreAddedCalls, restoreEditedSource } from './preset-content.js';
import { decodeRisuPreset, type RisuPresetRaw } from '../core/preset/risup-decoder.js';
import { expandChatML, translateRisuPreset } from '../core/preset/risup-translator.js';
import {
  hashBlockContent,
  isLegacyRisuPreset,
  readLumirealmPresetMeta,
  type LumirealmPresetMetadata,
  type OwnedPresetBlockMeta,
} from '../core/preset/owned-metadata.js';
import {
  PRESET_SOURCE_SCHEMA_VERSION,
  deletePresetSource,
  readPresetSource,
  writePresetSource,
  type PresetSourceStorageLike,
} from '../state/preset-source-store.js';

export interface PresetMigrationApi {
  list(options?: { limit?: number; offset?: number; userId?: string }): Promise<{
    data: UserPresetDTO[];
    total: number;
  }>;
  get(presetId: string, userId?: string): Promise<UserPresetDTO | null>;
  update(presetId: string, input: UserPresetUpdateDTO, userId?: string): Promise<UserPresetDTO>;
}

export interface PresetMigrationDeps {
  readonly presetsApi: PresetMigrationApi;
  readonly storage: PresetSourceStorageLike;
  readonly now?: () => number;
  readonly preserveBlockLinks?: boolean;
}

export interface MergedPresetUpgrade {
  readonly prompt_order: PromptBlockDTO[];
  readonly prompts: Record<string, unknown>;
  readonly metadata: Record<string, unknown>;
  readonly preservedVariablesCount: number;
  readonly preservedUserEdits: readonly string[];
  readonly upgradedBlockCount: number;
  readonly sourceSha256: string;
}

export interface AutoMigratePresetsResult {
  readonly upgraded: readonly string[];
  readonly preservedEdits: Readonly<Record<string, readonly string[]>>;
  readonly skippedNoSource: readonly string[];
  readonly failed: ReadonlyArray<{ readonly presetId: string; readonly error: string }>;
}

export interface UpgradePresetFromBytesResult {
  readonly presetId: string;
  readonly presetName: string;
  readonly preservedVariablesCount: number;
  readonly preservedUserEdits: readonly string[];
  readonly upgradedBlockCount: number;
}

function stripSnapshotExtras(block: PromptBlockDTO | PromptBlockSnapshotDTO): PromptBlockDTO {
  const rec = block as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {
    id: block.id,
    name: block.name,
    role: block.role,
    enabled: block.enabled,
    position: block.position,
    depth: block.depth,
    marker: block.marker,
    content: block.content,
    isLocked: typeof rec['isLocked'] === 'boolean' ? rec['isLocked'] : false,
    color: rec['color'] ?? null,
    injectionTrigger: Array.isArray(rec['injectionTrigger']) ? rec['injectionTrigger'] : [],
    group: rec['group'] ?? null,
  };
  if (rec['variables'] !== undefined) out['variables'] = rec['variables'];
  if (rec['characterTagTrigger'] !== undefined) {
    out['characterTagTrigger'] = rec['characterTagTrigger'];
  }
  if (rec['categoryMode'] !== undefined) {
    out['categoryMode'] = rec['categoryMode'];
  }
  return out as unknown as PromptBlockDTO;
}

function extendedSources(block: PromptBlockSnapshotDTO, pool: PromptBlockDTO[]): PromptBlockDTO[] {
  const full = pool.filter(b => b.content.trim() && block.content.includes(b.content));
  if (!full.length || pool.length === 1) return full;

  // A shared fragment (such as a separator) cannot identify the source of an internal edit.
  const overlaps = full.some(b => pool.some(other => other.content !== b.content && other.content.includes(b.content)));
  if (!overlaps) return full;
  const intact = pool.filter(b => {
    const start = b.content.indexOf('{{');
    const end = b.content.lastIndexOf('}}');
    return start >= 0 && end > start && block.content.includes(b.content.slice(start, end + 2)) &&
      full.every(part => b.content.includes(part.content));
  });
  if (intact.length === 1) return intact;
  throw new TranslationError('risup/migration_conflict', 'Ambiguous source for "' + block.name + '".');
}

export function mergePresetInPlace(
  existing: UserPresetDTO,
  raw: RisuPresetRaw,
  fallbackName?: string,
  opts?: { readonly overwriteUserEdits?: boolean; readonly preserveBlockLinks?: boolean },
): MergedPresetUpgrade {
  const targetName = fallbackName || existing.name;
  const owned = translateRisuPreset(raw, targetName, { owned: true, sourceCaptured: true, deferChatML: true });
  const existingMeta = readLumirealmPresetMeta(existing.metadata);
  if (!isLegacyRisuPreset(existing.metadata)) {
    throw new TranslationError('risup/not_legacy', 'Only a legacy Risu preset can be upgraded.');
  }
  const originalName = existing.metadata?.['risuPresetName'];
  if ((existingMeta?.sourceSha256 && existingMeta.sourceSha256 !== owned.sourceSha256) ||
      (raw.name && originalName && raw.name !== originalName)) {
    throw new TranslationError('risup/source_mismatch', 'Select the original file for this preset.');
  }
  const legacyBaseline = translateRisuPreset(raw, targetName, { owned: false });

  const existingBlocks: readonly PromptBlockSnapshotDTO[] = existing.prompt_order ?? [];
  const usedExistingIds = new Set<string>();
  const rawExistingPromptVars = (existing.metadata?.['promptVariables'] ?? {}) as Record<string, unknown>;
  const hasStash = (block: PromptBlockSnapshotDTO) => !!(block as { stashId?: string }).stashId;
  const seenIds = new Set<string>();
  for (const block of existingBlocks) {
    if (seenIds.has(block.id)) {
      throw new TranslationError('risup/migration_conflict', 'Duplicate prompt block ID.');
    }
    seenIds.add(block.id);
    if (block.sealed || block.sealedKey || block.sealedSource) {
      throw new TranslationError('risup/migration_conflict', `Cannot migrate sealed block "${block.name}".`);
    }
    if ((block.placementBinding || hasStash(block)) && !opts?.preserveBlockLinks) {
      throw new TranslationError('risup/migration_conflict', 'Update Lumiverse to preserve linked blocks and placement bindings.');
    }
  }

  const existingByItemKey = new Map<string, PromptBlockSnapshotDTO>();
  if (existingMeta?.blockMeta) {
    for (const block of existingBlocks) {
      const meta = existingMeta.blockMeta[block.id];
      if (meta) {
        const key = `${meta.itemIndex}:${meta.type}`;
        if (existingByItemKey.has(key)) {
          throw new TranslationError('risup/migration_conflict', `Ambiguous source for "${block.name}".`);
        }
        existingByItemKey.set(key, block);
      }
    }
  }

  const legacyBlockByItemKey = new Map<string, PromptBlockDTO>();
  for (const block of legacyBaseline.preset.prompt_order ?? []) {
    const meta = legacyBaseline.blockMeta[block.id];
    if (meta) {
      legacyBlockByItemKey.set(`${meta.itemIndex}:${meta.type}`, block);
    }
  }

  const existingContentBlocks = existingBlocks.filter(b => b.marker !== 'category');
  // A deleted block must not claim a surviving sibling with the same default title.
  const unbound = [...legacyBlockByItemKey].filter(([key]) => !existingByItemKey.has(key)).map(([, block]) => block);
  const reserved = new Map<string, PromptBlockDTO>();
  const aligned = (a: PromptBlockSnapshotDTO, b: PromptBlockDTO) =>
    a.position === b.position && a.depth === b.depth && a.role === b.role;
  const withoutMeta = existingContentBlocks.filter(block => !existingMeta?.blockMeta?.[block.id]);
  // Different Risu calls can have identical translations. Only interchangeable originals may pair by occurrence.
  const definitions = new Map<PromptBlockDTO, string>();
  if (withoutMeta.length) {
    for (const { id, ...block } of owned.preset.prompt_order ?? []) {
      const meta = owned.blockMeta[id];
      if (!meta) continue;
      const { itemIndex, ...settings } = meta;
      const legacy = legacyBlockByItemKey.get(`${itemIndex}:${meta.type}`);
      if (legacy) definitions.set(legacy, JSON.stringify([block, settings]));
    }
  }
  // Reserve intact bodies, then prefix/suffix edits, before using a shared default title.
  for (const pass of ['exact', 'extended', 'title']) {
    const claimed = new Set(reserved.values());
    const remaining = unbound.filter(b => !claimed.has(b));
    for (const block of withoutMeta) {
      if (reserved.has(block.id)) continue;
      const siblings = remaining.filter(b => b.marker === block.marker);
      const named = siblings.filter(b => b.name === block.name);
      let matches = named;
      if (pass === 'exact') {
        matches = named.filter(b => b.content === block.content);
        if (!matches.length && block.content) matches = siblings.filter(b => b.content === block.content);
      } else if (pass === 'extended') {
        matches = extendedSources(block, named.length ? named : siblings);
      }
      if (!matches.length) continue;
      const possible = matches.length === 1 ? matches : matches.filter(b => aligned(block, b));
      const chosen = possible.length === 1 ? possible[0] : possible.find(b => !claimed.has(b));
      if (!chosen || (possible.length > 1 && (!definitions.has(chosen) ||
          possible.some(b => definitions.get(b) !== definitions.get(chosen))))) {
        throw new TranslationError('risup/migration_conflict', 'Ambiguous source for "' + block.name + '".');
      }
      reserved.set(block.id, chosen);
      claimed.add(chosen);
    }
  }
  const findMatchingExistingBlock = (
    key: string, legacy: PromptBlockDTO | undefined,
  ): PromptBlockSnapshotDTO | undefined => {
    const byMeta = existingByItemKey.get(key);
    if (byMeta && !usedExistingIds.has(byMeta.id)) return byMeta;
    if (!legacy) return;
    const candidates = withoutMeta.filter(b => !usedExistingIds.has(b.id) &&
      b.marker === legacy.marker && (!reserved.has(b.id) || reserved.get(b.id) === legacy));
    const assigned = candidates.filter(b => reserved.get(b.id) === legacy);
    if (assigned.length === 1) return assigned[0];
    if (assigned.length > 1) {
      const named = assigned.filter(b => b.name === legacy.name);
      if (named.length === 1) return named[0];
      const placed = (named.length ? named : assigned).filter(b => aligned(b, legacy));
      if (placed.length === 1) return placed[0];
      throw new TranslationError('risup/migration_conflict', `Ambiguous duplicate block "${legacy.name}".`);
    }
    if (legacy.marker && candidates.length === 1) return candidates[0];
    if (existingMeta?.blockMeta || !candidates.length) return undefined;
    // Reserve recognizable siblings before using placement as evidence for a renamed edit.
    const siblings = [...legacyBlockByItemKey.values()].filter(b => b.marker === legacy.marker);
    const resembles = (a: PromptBlockSnapshotDTO, b: PromptBlockDTO) =>
      a.name === b.name || (!!b.content && a.content === b.content);
    const unmatched = candidates.filter(a => !siblings.some(b => resembles(a, b)));
    const missing = siblings.filter(b => !existingContentBlocks.some(a => a.marker === b.marker && resembles(a, b)));
    if (unmatched.length === 1 && missing.length === 1) {
      const [only] = unmatched;
      if (only && aligned(only, legacy)) return only;
    }
    if (unmatched.length) {
      throw new TranslationError('risup/migration_conflict', `Cannot identify the edited block "${legacy.name}" unambiguously.`);
    }
    return undefined;
  };

  const mergedBlocks: PromptBlockDTO[] = [];
  const mergedPromptVariables: Record<string, Record<string, unknown>> = {};
  const mergedBlockMeta: Record<string, OwnedPresetBlockMeta> = {};
  const preservedUserEdits: string[] = [];
  let preservedVariablesCount = 0;
  let upgradedBlockCount = 0;

  for (const newBlock of owned.preset.prompt_order ?? []) {
    if (newBlock.marker === 'category') {
      const available = existingBlocks.filter(b => b.marker === 'category' && !usedExistingIds.has(b.id));
      const firstVar = newBlock.variables?.[0]?.name;
      const byVariable = firstVar ? available.filter(b => b.variables?.some(v => v.name === firstVar)) : [];
      const matches = byVariable.length ? byVariable : available.filter(b => b.name === newBlock.name);
      if (matches.length > 1) {
        throw new TranslationError('risup/migration_conflict', `Ambiguous category "${newBlock.name}".`);
      }
      const category = matches[0] ?? newBlock;
      usedExistingIds.add(category.id);
      mergedBlocks.push(stripSnapshotExtras(category));
      continue;
    }

    const newMeta = owned.blockMeta[newBlock.id];
    const key = `${newMeta?.itemIndex}:${newMeta?.type}`;
    const legacyBlock = legacyBlockByItemKey.get(key) ??
      (newBlock.marker === 'chat_history' ? legacyBlockByItemKey.get('-1:chat') : undefined);
    const matched = findMatchingExistingBlock(key, legacyBlock);
    // A missing legacy slot was deleted. Only genuinely new structural slots may be added.
    if (!matched && legacyBlock) continue;
    const blockId = matched ? matched.id : newBlock.id;
    usedExistingIds.add(blockId);

    let finalContent = newBlock.content;
    let finalEnabled = newBlock.enabled;

    if (matched) {
      if (legacyBlock && matched.marker !== legacyBlock.marker) {
        throw new TranslationError('risup/migration_conflict', `The marker of "${matched.name}" was changed.`);
      }
      if (newMeta?.type === 'chatML' && (matched.role !== legacyBlock?.role || hasStash(matched) || matched.placementBinding)) {
        throw new TranslationError('risup/migration_conflict', `Cannot split a linked or role-edited ChatML block "${matched.name}".`);
      }
      if (matched.enabled !== legacyBlock?.enabled) finalEnabled = matched.enabled;
      const recordedBaseline = existingMeta?.blockMeta?.[matched.id]?.baselineSha256 ?? null;
      const expectedBaseline = recordedBaseline
        ?? (legacyBlock ? hashBlockContent(legacyBlock.content) : null);
      const currentHash = hashBlockContent(matched.content);
      const userEdited = expectedBaseline !== null && currentHash !== expectedBaseline && matched.content !== newBlock.content;
      if (userEdited && !opts?.overwriteUserEdits) {
        if (!legacyBlock || hashBlockContent(legacyBlock.content) !== expectedBaseline) {
          throw new TranslationError('risup/source_mismatch', `Cannot verify the original block "${matched.name}".`);
        }
        const emptyWrapper = !newBlock.content.trim() && newMeta &&
          ['description', 'persona', 'authornote', 'memory'].includes(newMeta.type);
        const implicitSlot = emptyWrapper && newMeta.type !== 'memory' && legacyBlock.content === '{{' + newMeta.type + '}}';
        const source = implicitSlot ? '{{slot}}' : newBlock.content;
        // Text from an earlier plain block is not the source of a user-authored wrapper.
        const restored = emptyWrapper && !implicitSlot ? matched.content
          : restoreEditedSource(legacyBlock.content, source, matched.content, matched.name);
        finalContent = restoreAddedCalls(restored, source, matched.name);
        preservedUserEdits.push(matched.name || blockId);
      } else {
        upgradedBlockCount += 1;
      }
    } else {
      upgradedBlockCount += 1;
    }

    const finalBlock = matched ? stripSnapshotExtras(matched) : { ...newBlock };
    finalBlock.enabled = finalEnabled;
    finalBlock.content = finalContent;
    if (matched && legacyBlock) {
      finalBlock.marker = newBlock.marker;
      if (matched.role === legacyBlock.role) finalBlock.role = newBlock.role;
      if (matched.position === legacyBlock.position && matched.depth === legacyBlock.depth) {
        finalBlock.position = newBlock.position;
        finalBlock.depth = newBlock.depth;
      }
      if (hasStash(matched) && (finalContent !== matched.content || matched.marker !== finalBlock.marker)) {
        throw new TranslationError('risup/migration_conflict', `Unlink shared block "${matched.name}" before changing its source.`);
      }
    }
    mergedBlocks.push(finalBlock);

    if (newMeta) {
      mergedBlockMeta[blockId] = {
        ...newMeta,
        baselineSha256: hashBlockContent(finalContent),
      };
    }
  }

  // Reuse the live order of retained blocks. New structural slots stay at their template positions.
  const byId = new Map(mergedBlocks.map(b => [b.id, b]));
  const retained = existingBlocks.filter(b => byId.has(b.id));
  let next = 0;
  for (const [index, block] of mergedBlocks.entries()) {
    if (seenIds.has(block.id)) mergedBlocks[index] = byId.get(retained[next++]!.id)!;
  }
  const hasAssemblyHeader = mergedBlocks.some(
    (b) => b.marker === 'category' && b.name === '🧩 Prompt Assembly',
  );
  const sourceMatched = !!existingMeta?.sourceSha256 || mergedBlocks.some(b =>
    seenIds.has(b.id) && b.marker !== 'chat_history' && b.marker !== 'category',
  );
  let lastAnchorId: string | null = null;
  for (const existingBlock of existingBlocks) {
    if (usedExistingIds.has(existingBlock.id)) {
      lastAnchorId = existingBlock.id;
      continue;
    }
    const oldMeta = existingMeta?.blockMeta?.[existingBlock.id];
    if (oldMeta?.type === 'cache') {
      const baseline = legacyBlockByItemKey.get(`${oldMeta.itemIndex}:cache`);
      const bucket = rawExistingPromptVars[existingBlock.id];
      const untouched = baseline
        ? existingBlock.content === baseline.content && existingBlock.name === baseline.name &&
          existingBlock.enabled === baseline.enabled && existingBlock.role === baseline.role &&
          existingBlock.position === baseline.position && existingBlock.depth === baseline.depth
        : !existingBlock.content && ['Cache', 'Cache Point'].includes(existingBlock.name);
      if (untouched && !existingBlock.variables?.length && !existingBlock.placementBinding && !hasStash(existingBlock) &&
          !existingBlock.injectionTrigger?.length && !existingBlock.characterTagTrigger && !existingBlock.color &&
          !existingBlock.group && !existingBlock.isLocked && !(bucket && Object.keys(bucket).length)) continue;
      preservedUserEdits.push(existingBlock.name || existingBlock.id);
    }
    if (
      existingBlock.marker === 'category' &&
      existingBlock.name === '🧩 Prompt Assembly' &&
      hasAssemblyHeader
    ) {
      continue;
    }

    const preserved = stripSnapshotExtras(existingBlock);
    if (preserved.marker !== 'category') {
      preserved.content = restoreAddedCalls(preserved.content, sourceMatched ? '' : undefined, preserved.name);
      if (hasStash(existingBlock) && preserved.content !== existingBlock.content) {
        throw new TranslationError('risup/migration_conflict', 'Unlink shared block "' + preserved.name + '" before changing its source.');
      }
    }
    if (lastAnchorId !== null) {
      const anchorIdx = mergedBlocks.findIndex((b) => b.id === lastAnchorId);
      if (anchorIdx >= 0) {
        mergedBlocks.splice(anchorIdx + 1, 0, preserved);
      } else {
        mergedBlocks.push(preserved);
      }
    } else {
      mergedBlocks.unshift(preserved);
    }
    lastAnchorId = preserved.id;
  }

  expandChatML(mergedBlocks, mergedBlockMeta);
  for (const block of mergedBlocks) {
    const existingBucket = rawExistingPromptVars[block.id];
    if (existingBucket && typeof existingBucket === 'object' && !Array.isArray(existingBucket)) {
      const copy = { ...(existingBucket as Record<string, unknown>) };
      mergedPromptVariables[block.id] = copy;
      preservedVariablesCount += Object.keys(copy).length;
    } else if (block.variables?.length) {
      mergedPromptVariables[block.id] = Object.fromEntries(block.variables.map(v => [v.name, v.defaultValue]));
    }
  }

  const ownedLumirealm = readLumirealmPresetMeta(owned.preset.metadata);
  const nextLumirealm: LumirealmPresetMetadata = {
    ...(ownedLumirealm ?? {}),
    schemaVersion: 1,
    prompt_owner: true,
    mode: 'owned-verbatim',
    sourceCaptured: true,
    sourceSha256: owned.sourceSha256,
    blockMeta: mergedBlockMeta,
  };

  const mergedMetadata: Record<string, unknown> = {
    ...(existing.metadata ?? {}),
    ...(owned.preset.metadata ?? {}),
    promptVariables: mergedPromptVariables,
    lumirealm: nextLumirealm,
  };

  const prompts = { ...existing.prompts };
  for (const [key, defaults] of Object.entries(owned.preset.prompts ?? {})) {
    const current = prompts[key];
    prompts[key] = {
      ...(defaults as Record<string, unknown>),
      ...(current && typeof current === 'object' ? current : {}),
    };
  }
  return {
    prompt_order: mergedBlocks,
    prompts,
    metadata: mergedMetadata,
    preservedVariablesCount,
    preservedUserEdits,
    upgradedBlockCount,
    sourceSha256: owned.sourceSha256,
  };
}

function saveUpgrade(deps: PresetMigrationDeps, userId: string, preset: UserPresetDTO, merged: MergedPresetUpgrade) {
  return deps.presetsApi.update(preset.id, {
    ...(deps.preserveBlockLinks ? { preserve_block_links: true } : {}),
    prompt_order: merged.prompt_order,
    prompts: merged.prompts,
    metadata: merged.metadata,
    expected_cache_revision: preset.cache_revision,
  }, userId);
}

export async function autoMigrateSourceCapturedPresets(
  deps: PresetMigrationDeps,
  userId: string,
): Promise<AutoMigratePresetsResult> {
  const upgraded: string[] = [];
  const preservedEdits: Record<string, readonly string[]> = {};
  const skippedNoSource: string[] = [];
  const failed: Array<{ readonly presetId: string; readonly error: string }> = [];

  const PAGE_SIZE = 200;
  const presets: UserPresetDTO[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await deps.presetsApi.list({ limit: PAGE_SIZE, offset, userId });
    presets.push(...page.data);
    if (page.data.length < PAGE_SIZE || presets.length >= page.total) break;
  }

  for (const preset of presets) {
    if (!isLegacyRisuPreset(preset.metadata)) continue;
    try {
      const stored = readLumirealmPresetMeta(preset.metadata)?.sourceCaptured
        ? await readPresetSource(deps.storage, userId, preset.id) : null;
      if (!stored) {
        skippedNoSource.push(preset.id);
        continue;
      }
      const merged = mergePresetInPlace(preset, stored.raw, preset.name, deps);
      await saveUpgrade(deps, userId, preset, merged);
      upgraded.push(preset.id);
      if (merged.preservedUserEdits.length > 0) {
        preservedEdits[preset.id] = merged.preservedUserEdits;
      }
    } catch (err) {
      failed.push({
        presetId: preset.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { upgraded, preservedEdits, skippedNoSource, failed };
}

const activeUpgrades = new Set<string>();

export async function upgradePresetFromBytes(
  deps: PresetMigrationDeps,
  userId: string,
  presetId: string,
  bytes: Uint8Array,
  fileName: string,
  opts?: { readonly overwriteUserEdits?: boolean },
): Promise<UpgradePresetFromBytesResult> {
  const existing = await deps.presetsApi.get(presetId, userId);
  if (!existing) {
    throw new Error(`Preset "${presetId}" was not found`);
  }
  const raw = await decodeRisuPreset(bytes, fileName);
  const merged = mergePresetInPlace(existing, raw, existing.name, {
    ...opts, ...(deps.preserveBlockLinks ? { preserveBlockLinks: true } : {}),
  });
  const key = JSON.stringify([userId, presetId]);
  if (activeUpgrades.has(key)) throw new TranslationError('risup/migration_conflict', 'This upgrade is already running.');
  activeUpgrades.add(key);
  let updated: UserPresetDTO;
  try {
    const previous = await readPresetSource(deps.storage, userId, presetId);
    if (previous && previous.source_sha256 !== merged.sourceSha256) {
      throw new TranslationError('risup/source_mismatch', 'Select the original file for this preset.');
    }
    // The revision-checked host write is the commit point. Keep any pre-existing archive on conflict.
    try {
      if (!previous) {
        await writePresetSource(deps.storage, userId, {
          schema_version: PRESET_SOURCE_SCHEMA_VERSION, preset_id: presetId, filename: fileName,
          imported_at: (deps.now ?? Date.now)(), source_sha256: merged.sourceSha256, raw,
        });
      }
      updated = await saveUpgrade(deps, userId, existing, merged);
    } catch (err) {
      if (!previous) await deletePresetSource(deps.storage, userId, presetId);
      throw err;
    }
  } finally {
    activeUpgrades.delete(key);
  }
  return {
    presetId: updated.id,
    presetName: updated.name,
    preservedVariablesCount: merged.preservedVariablesCount,
    preservedUserEdits: merged.preservedUserEdits,
    upgradedBlockCount: merged.upgradedBlockCount,
  };
}
