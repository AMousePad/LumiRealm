import type {
  PromptBlockDTO,
  PromptBlockSnapshotDTO,
  PromptVariableDefDTO,
  UserPresetDTO,
  UserPresetUpdateDTO,
} from 'lumiverse-spindle-types';
import { TranslationError } from '../core/errors.js';
import { restoreEditedSource } from './preset-content.js';
import { decodeRisuPreset, type RisuPresetRaw } from '../core/preset/risup-decoder.js';
import { translateRisuPreset } from '../core/preset/risup-translator.js';
import {
  hashBlockContent,
  isLegacyRisuPreset,
  readLumirealmPresetMeta,
  type LumirealmPresetMetadata,
  type OwnedPresetBlockMeta,
} from '../core/preset/owned-metadata.js';
import {
  PRESET_SOURCE_SCHEMA_VERSION,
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

interface ExistingCategoryInfo {
  readonly id: string;
  readonly name: string;
  readonly variables: readonly PromptVariableDefDTO[];
}

function collectExistingVariableState(existing: UserPresetDTO): {
  readonly valuesByVarName: Map<string, unknown>;
  readonly labelByVarName: Map<string, string>;
  readonly optionLabelsByVarName: Map<string, Map<string, string>>;
  readonly categoriesByFirstVar: Map<string, ExistingCategoryInfo>;
  readonly categoriesByName: Map<string, ExistingCategoryInfo>;
} {
  const valuesByVarName = new Map<string, unknown>();
  const labelByVarName = new Map<string, string>();
  const optionLabelsByVarName = new Map<string, Map<string, string>>();
  const categoriesByFirstVar = new Map<string, ExistingCategoryInfo>();
  const categoriesByName = new Map<string, ExistingCategoryInfo>();

  const rawPromptVars = (existing.metadata?.['promptVariables'] ?? {}) as Record<string, unknown>;
  for (const bucket of Object.values(rawPromptVars)) {
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
    for (const [varName, value] of Object.entries(bucket as Record<string, unknown>)) {
      if (!valuesByVarName.has(varName)) {
        valuesByVarName.set(varName, value);
      }
    }
  }

  for (const block of existing.prompt_order ?? []) {
    if (block.marker !== 'category') continue;
    const vars = Array.isArray(block.variables) ? (block.variables as PromptVariableDefDTO[]) : [];
    const info: ExistingCategoryInfo = { id: block.id, name: block.name, variables: vars };
    if (!categoriesByName.has(block.name)) {
      categoriesByName.set(block.name, info);
    }
    if (vars.length > 0 && vars[0]?.name && !categoriesByFirstVar.has(vars[0].name)) {
      categoriesByFirstVar.set(vars[0].name, info);
    }
    for (const v of vars) {
      if (!v?.name) continue;
      if (v.label && !labelByVarName.has(v.name)) {
        labelByVarName.set(v.name, v.label);
      }
      if ('options' in v && Array.isArray(v.options) && v.options.length > 0) {
        const optMap = optionLabelsByVarName.get(v.name) ?? new Map<string, string>();
        for (const opt of v.options) {
          if (opt && typeof opt.value === 'string' && typeof opt.label === 'string') {
            optMap.set(opt.value, opt.label);
          }
        }
        optionLabelsByVarName.set(v.name, optMap);
      }
    }
  }

  return {
    valuesByVarName,
    labelByVarName,
    optionLabelsByVarName,
    categoriesByFirstVar,
    categoriesByName,
  };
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

export function mergePresetInPlace(
  existing: UserPresetDTO,
  raw: RisuPresetRaw,
  fallbackName?: string,
  opts?: { readonly overwriteUserEdits?: boolean },
): MergedPresetUpgrade {
  const targetName = fallbackName || existing.name;
  const owned = translateRisuPreset(raw, targetName, { owned: true, sourceCaptured: true });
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

  const existingVarState = collectExistingVariableState(existing);
  const existingBlocks: readonly PromptBlockSnapshotDTO[] = existing.prompt_order ?? [];
  const usedExistingIds = new Set<string>();

  const existingByItemKey = new Map<string, PromptBlockSnapshotDTO>();
  if (existingMeta?.blockMeta) {
    for (const block of existingBlocks) {
      const meta = existingMeta.blockMeta[block.id];
      if (meta) {
        existingByItemKey.set(`${meta.itemIndex}:${meta.type}`, block);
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
  const findMatchingExistingBlock = (
    key: string, legacy: PromptBlockDTO | undefined,
  ): PromptBlockSnapshotDTO | undefined => {
    const byMeta = existingByItemKey.get(key);
    if (byMeta && !usedExistingIds.has(byMeta.id)) return byMeta;
    if (!legacy) return;
    const candidates = existingContentBlocks.filter(b =>
      !usedExistingIds.has(b.id) && !existingMeta?.blockMeta?.[b.id] &&
      b.position === legacy.position && b.depth === legacy.depth && b.role === legacy.role &&
      b.marker === legacy.marker,
    );
    const named = candidates.filter(b => b.name === legacy.name);
    const exact = named.find(b => b.content === legacy.content);
    if (exact) return exact;
    const renamed = candidates.filter(b => b.content === legacy.content);
    if (renamed.length === 1 && (!named.length || legacy.content)) return renamed[0];
    if (named.length === 1) return named[0];
    if (legacy.marker && candidates.length === 1) return candidates[0];
    const extended = candidates.filter(b => legacy.content && b.content.includes(legacy.content));
    if (!named.length && !renamed.length && extended.length === 1) return extended[0];
    if (named.length || renamed.length || extended.length) {
      throw new TranslationError('risup/migration_conflict', `Cannot identify the original block "${legacy.name}" unambiguously.`);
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
      const vars = Array.isArray(newBlock.variables) ? (newBlock.variables as PromptVariableDefDTO[]) : [];
      const firstVarName = vars[0]?.name;
      const matchedCat =
        (firstVarName ? existingVarState.categoriesByFirstVar.get(firstVarName) : undefined) ??
        existingVarState.categoriesByName.get(newBlock.name);
      const blockId = matchedCat && !usedExistingIds.has(matchedCat.id) ? matchedCat.id : newBlock.id;
      usedExistingIds.add(blockId);

      const remappedVars: PromptVariableDefDTO[] = vars.map((v) => {
        const preservedLabel = existingVarState.labelByVarName.get(v.name) ?? v.label;
        const optLabels = existingVarState.optionLabelsByVarName.get(v.name);
        if ('options' in v && Array.isArray(v.options) && optLabels) {
          return {
            ...v,
            label: preservedLabel,
            options: v.options.map((opt) => ({
              ...opt,
              label: optLabels.get(opt.value) ?? opt.label,
            })),
          } as PromptVariableDefDTO;
        }
        return {
          ...v,
          label: preservedLabel,
        } as PromptVariableDefDTO;
      });

      if (remappedVars.length > 0) {
        const bucket: Record<string, unknown> = {};
        for (const v of remappedVars) {
          if (existingVarState.valuesByVarName.has(v.name)) {
            bucket[v.name] = existingVarState.valuesByVarName.get(v.name);
            preservedVariablesCount += 1;
          } else {
            bucket[v.name] = v.defaultValue;
          }
        }
        mergedPromptVariables[blockId] = bucket;
      }

      mergedBlocks.push(
        stripSnapshotExtras({
          ...newBlock,
          id: blockId,
          name: matchedCat?.name ?? newBlock.name,
          ...(newBlock.variables !== undefined ? { variables: remappedVars } : {}),
        }),
      );
      continue;
    }

    const newMeta = owned.blockMeta[newBlock.id];
    const key = `${newMeta?.itemIndex}:${newMeta?.type}`;
    const legacyBlock = legacyBlockByItemKey.get(key) ??
      (newBlock.marker === 'chat_history' ? legacyBlockByItemKey.get('-1:chat') : undefined);
    const matched = findMatchingExistingBlock(key, legacyBlock);
    const blockId = matched ? matched.id : newBlock.id;
    usedExistingIds.add(blockId);

    let finalContent = newBlock.content;
    let finalEnabled = newBlock.enabled;

    if (matched) {
      finalEnabled = matched.enabled;
      const recordedBaseline = existingMeta?.blockMeta?.[matched.id]?.baselineSha256 ?? null;
      const expectedBaseline = recordedBaseline
        ?? (legacyBlock ? hashBlockContent(legacyBlock.content) : null);
      const currentHash = hashBlockContent(matched.content);
      const userEdited = expectedBaseline !== null && currentHash !== expectedBaseline && matched.content !== newBlock.content;
      if (userEdited && !opts?.overwriteUserEdits) {
        if (!legacyBlock || hashBlockContent(legacyBlock.content) !== expectedBaseline) {
          throw new TranslationError('risup/source_mismatch', `Cannot verify the original block "${matched.name}".`);
        }
        finalContent = restoreEditedSource(legacyBlock.content, newBlock.content, matched.content, matched.name);
        preservedUserEdits.push(matched.name || blockId);
      } else {
        upgradedBlockCount += 1;
      }
    } else {
      upgradedBlockCount += 1;
    }

    const finalBlock = stripSnapshotExtras({
      ...newBlock,
      id: blockId,
      name: matched ? matched.name : newBlock.name,
      enabled: finalEnabled,
      content: finalContent,
    });
    mergedBlocks.push(finalBlock);

    if (newMeta) {
      mergedBlockMeta[blockId] = {
        ...newMeta,
        baselineSha256: hashBlockContent(finalContent),
      };
    }
  }

  const rawExistingPromptVars = (existing.metadata?.['promptVariables'] ?? {}) as Record<string, unknown>;
  const hasAssemblyHeader = mergedBlocks.some(
    (b) => b.marker === 'category' && b.name === '🧩 Prompt Assembly',
  );
  let lastAnchorId: string | null = null;
  for (const existingBlock of existingBlocks) {
    if (usedExistingIds.has(existingBlock.id)) {
      lastAnchorId = existingBlock.id;
      continue;
    }
    if (existingMeta?.blockMeta?.[existingBlock.id]?.type === 'cache') continue;
    if (
      existingBlock.marker === 'category' &&
      existingBlock.name === '🧩 Prompt Assembly' &&
      hasAssemblyHeader
    ) {
      continue;
    }

    const preserved = stripSnapshotExtras(existingBlock);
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

    const existingBucket = rawExistingPromptVars[existingBlock.id];
    if (existingBucket && typeof existingBucket === 'object' && !Array.isArray(existingBucket)) {
      const copy = { ...(existingBucket as Record<string, unknown>) };
      mergedPromptVariables[existingBlock.id] = copy;
      preservedVariablesCount += Object.keys(copy).length;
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
    const stored = await readPresetSource(deps.storage, userId, preset.id);
    if (!stored) {
      skippedNoSource.push(preset.id);
      continue;
    }
    try {
      const merged = mergePresetInPlace(preset, stored.raw, preset.name);
      await deps.presetsApi.update(
        preset.id,
        {
          prompt_order: merged.prompt_order,
          prompts: merged.prompts,
          metadata: merged.metadata,
          expected_cache_revision: preset.cache_revision,
        },
        userId,
      );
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
  const merged = mergePresetInPlace(existing, raw, existing.name, opts);
  const updated = await deps.presetsApi.update(
    presetId,
    {
      prompt_order: merged.prompt_order,
      prompts: merged.prompts,
      metadata: merged.metadata,
      expected_cache_revision: existing.cache_revision,
    },
    userId,
  );
  await writePresetSource(deps.storage, userId, {
    schema_version: PRESET_SOURCE_SCHEMA_VERSION,
    preset_id: updated.id,
    filename: fileName,
    imported_at: (deps.now ?? Date.now)(),
    source_sha256: merged.sourceSha256,
    raw,
  });
  return {
    presetId: updated.id,
    presetName: updated.name,
    preservedVariablesCount: merged.preservedVariablesCount,
    preservedUserEdits: merged.preservedUserEdits,
    upgradedBlockCount: merged.upgradedBlockCount,
  };
}
