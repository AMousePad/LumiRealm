import type {
  WorldInfoInterceptorCtxDTO,
  WorldInfoInterceptorEntryDTO,
  WorldInfoInterceptorPlacementDTO,
  WorldInfoInterceptorResultDTO,
} from 'lumiverse-spindle-types';
import type { LumiWorldBookEntry } from '../core/lumiverse/types.js';
import { readLoreDecorators } from '../core/mappers/lorebook-decorators.js';
import { parseRisuDefaultVariables, withPromptSwitches, type LumirealmPresetMetadata } from '../core/preset/owned-metadata.js';
import {
  extractAuthorsNoteText,
  extractRisuMessageFrame,
  orderRisuLore,
  resolveAuthorNoteMacro,
} from '../interpreter/preset/runtime-evaluator.js';
import type { ActiveCard } from '../interpreter/dispatch.js';
import { readLocalLore } from '../interpreter/runtime/local-lore.js';
import { clearDecoratorBuffers } from '../interpreter/decorator-buffers.js';
import { hasAfterDescriptionPosition, runOwnedLoreInterceptor, type OwnedLoreEntry } from '../payload/owned-lore-runtime.js';
import {
  buildRisuWorldInfoOverrides,
  descriptionPlacement,
  postEverythingPlacement,
  type RisuPresetPlacement,
} from '../payload/risu-world-info-depth-placement.js';
import type { WorldInfoEntryView } from '../payload/world-info-entry.js';
import { recordPresetToggleValues } from '../state/variables/preset-toggle-values.js';
import type { CreateLumiInterceptorsDeps } from './deps.js';

interface OwnedScan {
  readonly excludeGreeting?: true;
  readonly sourceOrder?: number;
  readonly preventRecursion?: true;
  readonly excludeRecursion?: true;
  readonly priority?: number;
  readonly probabilities?: readonly number[];
  readonly messageStart?: number;
  readonly primaryKeys?: readonly string[];
  readonly secondaryGroups?: readonly (readonly string[])[];
  readonly excludedGroups?: readonly { readonly keys: readonly string[]; readonly all?: true }[];
  readonly matchWholeWords?: boolean;
  readonly regexLiterals?: true;
  readonly literalMode?: 'risu';
}

type OwnedPlacement = (
  | WorldInfoInterceptorPlacementDTO
  | RisuPresetPlacement
  | { readonly type: 'outlet_only'; readonly slotName?: string }
) & { readonly ownerData?: Readonly<Record<string, string>> };

type OwnedMutation = Omit<NonNullable<WorldInfoInterceptorResultDTO['mutated']>[number], 'placement'> & {
  readonly placement?: OwnedPlacement;
  readonly scan?: OwnedScan;
};

export interface OwnedWorldInfoCtx extends WorldInfoInterceptorCtxDTO {
  readonly ownsPreset?: true;
  readonly matchedTags?: readonly string[];
  readonly ownedPreset?: {
    readonly id: string;
    readonly metadata?: LumirealmPresetMetadata;
    readonly promptVariables: Record<string, unknown>;
    readonly promptVariableDefaults: Record<string, unknown>;
    readonly userName: string;
    readonly charName: string;
    readonly personaText: string;
    readonly model: string;
    readonly frameVariables?: Readonly<Record<string, string>>;
  };
}

export type OwnedWorldInfoResult = Omit<WorldInfoInterceptorResultDTO, 'mutated' | 'activationOverrides'> & {
  readonly additionalEntries?: readonly WorldInfoInterceptorEntryDTO[];
  readonly mutated?: readonly OwnedMutation[];
  readonly notifyOnMatch?: readonly { readonly id: string; readonly tag: string }[];
  readonly activationOverrides?: { readonly sourceTokenBudget?: number };
};

const isStamped = (entry: WorldInfoInterceptorEntryDTO) => typeof entry.extensions?.['_risu_source_hash'] === 'string';

// convertCharbook installs loreSettings only when all three fields are present.
function cardLoreSettings(active: ActiveCard) {
  const source = active.lumirealm.source?.card as Record<string, unknown> | null | undefined;
  const data = (source?.['data'] ?? source) as Record<string, unknown> | null | undefined;
  const book = data?.['character_book'] as Record<string, unknown> | null | undefined;
  if (!book || typeof book !== 'object') return undefined;
  const { scan_depth, recursive_scanning, token_budget, extensions } = book;
  if (recursive_scanning == null || token_budget == null || scan_depth == null) return undefined;
  return {
    disableRecursion: recursive_scanning === false,
    sourceTokenBudget: Number.isSafeInteger(token_budget) ? Math.max(0, token_budget as number) : undefined,
    fullWordMatching: (extensions as Record<string, unknown> | undefined)?.['risu_fullWordMatching'] === true,
    scanDepth: Number.isSafeInteger(scan_depth) ? scan_depth as number : null,
  };
}

function scanOptions(
  entry: WorldInfoInterceptorEntryDTO,
  messageCount: number,
  defaultDepth: number | null,
  fullWordMatching: boolean,
  recovered?: LumiWorldBookEntry,
): OwnedScan {
  const keys = recovered ?? entry;
  const groups: (readonly string[])[] = keys.selective && keys.keysecondary.length ? [keys.keysecondary] : [];
  const excludedGroups: { keys: readonly string[]; all?: true }[] = [];
  let matchWholeWords = keys.match_whole_words === true ||
    (fullWordMatching && keys.extensions['_risu_match_partial_word'] !== true);
  for (const { name, args } of readLoreDecorators(keys.content, keys.extensions['_risu_decorators']).active) {
    if (name === 'match_full_word' || name === 'match_partial_word') matchWholeWords = name === 'match_full_word';
    if (name === 'additional_keys' && args.length) groups.push(args);
    if (name === 'exclude_keys' && args.length) excludedGroups.push({ keys: args });
    if (name === 'exclude_keys_all') excludedGroups.push({ keys: args, all: true });
  }
  const depth = keys.scan_depth ?? defaultDepth;
  return {
    excludeGreeting: true,
    ...(typeof depth === 'number' ? { messageStart: messageCount - depth } : {}),
    ...(recovered ? { primaryKeys: recovered.key } : {}),
    ...(groups.length || (recovered && entry.selective) ? { secondaryGroups: groups } : {}),
    ...(excludedGroups.length ? { excludedGroups } : {}),
    ...(keys.use_regex ? { regexLiterals: true } : { literalMode: 'risu', matchWholeWords }),
  };
}

function storedPlacement(entry: WorldInfoInterceptorEntryDTO, view: WorldInfoEntryView): OwnedPlacement | undefined {
  const side = entry.extensions['_risu_description_side'];
  if (entry.position === 0 && side === 'before') return descriptionPlacement('before');
  if ((entry.position === 1 && side === 'after')
    || (entry.position === 0 && !side && hasAfterDescriptionPosition(view))) return descriptionPlacement('after');
  if (entry.position === 0) return { type: 'preset_block', marker: 'world_info_before', side: 'before', shared: true };
  if (entry.position !== 4) return undefined;
  const direction = entry.extensions['_risu_depth_direction']
    ?? (entry.extensions['_risu_reverse_depth_note'] ? 'from_end' : 'from_start');
  if (direction === 'from_end' || entry.depth > 0) {
    return {
      type: 'chat_depth',
      depth: Math.max(0, entry.depth),
      direction: direction === 'from_end' ? 'from_end' : 'from_start',
      role: entry.role === 'assistant' || entry.role === 'user' ? entry.role : 'system',
    };
  }
  return entry.depth === 0 ? postEverythingPlacement(entry.role) : undefined;
}

/** Hands entry selection to the host with RisuAI's rules, and keeps slots and injectors for the preset blocks that read them. */
export async function interceptOwnedWorldInfo(
  deps: CreateLumiInterceptorsDeps,
  ctx: OwnedWorldInfoCtx,
  active: ActiveCard | null,
  additionalEntries: readonly WorldInfoInterceptorEntryDTO[],
  readOnly: boolean,
  persistSticky: (names: readonly string[]) => Promise<void>,
): Promise<OwnedWorldInfoResult | void> {
  const settings = active ? cardLoreSettings(active) : undefined;
  const defaultScanDepth = settings?.scanDepth ?? ctx.activationSettings.globalScanDepth;
  const { placements, recovered } = active
    ? buildRisuWorldInfoOverrides(active, ctx.entries, readLocalLore(ctx.chatMetadata), true)
    : { placements: new Map<string, OwnedPlacement>(), recovered: new Map<string, LumiWorldBookEntry>() };
  const views = new Map(ctx.entries.map((entry): [string, OwnedLoreEntry] => {
    const hostKeyScan = isStamped(entry);
    const source = recovered.get(entry.id) ?? entry;
    const force = source.disabled && !entry.disabled ? false
      : hostKeyScan && source.constant ? source.extensions['_risu_force_activate'] : undefined;
    return [entry.id, {
      id: entry.id,
      disabled: entry.disabled,
      constant: entry.constant,
      scan_depth: source.scan_depth,
      comment: entry.comment ?? '',
      key: entry.key ?? [],
      keysecondary: entry.keysecondary ?? [],
      content: source.content ?? '',
      storedContent: entry.content ?? '',
      priority: entry.priority ?? 0,
      extensions: entry.extensions,
      hostKeyScan,
      ...(typeof force === 'boolean' ? { forceActivation: force } : {}),
      ...(hostKeyScan && entry.constant && entry.use_probability && entry.probability <= 0 ? { zeroProbability: true } : {}),
    }];
  }));
  const outcome = runOwnedLoreInterceptor({
    entries: [...views.values()],
    messages: ctx.messages,
    chatTurn: ctx.chatTurn,
    chatMetadata: ctx.chatMetadata,
    defaultScanDepth,
    ownsPreset: true,
  });

  const stamped = ctx.entries.filter(isStamped);
  const mutations = new Map<string, OwnedMutation>();
  const merge = (id: string, patch: Partial<OwnedMutation>): void => {
    mutations.set(id, { ...mutations.get(id), ...patch, id });
  };
  for (const { entryId, content, slotName, ownerData } of outcome.mutated) {
    const placement = slotName !== undefined || ownerData?.['injectLore'] !== undefined
      ? { type: 'outlet_only' as const, ...(slotName !== undefined ? { slotName } : {}), ...(ownerData ? { ownerData } : {}) }
      : undefined;
    merge(entryId, { content, ...(placement ? { placement } : {}) });
    if (!placement && ownerData) {
      const entry = stamped.find((candidate) => candidate.id === entryId);
      const target = placements.get(entryId) ?? (entry ? storedPlacement(entry, views.get(entryId)!) : undefined);
      // sendChat excludes injectors from ordinary lore but still honors an explicit second position.
      const ordinary = !target || (target.type === 'preset_block' && target.marker === 'world_info_before');
      merge(entryId, { placement: { ...(ordinary ? { type: 'outlet_only' as const } : target), ownerData } });
    }
  }

  if (ctx.userId && stamped.length > 0) {
    const preset = ctx.ownedPreset;
    const note = extractAuthorsNoteText(ctx.chatMetadata?.['authors_note']);
    const contents = stamped.map((entry) => mutations.get(entry.id)?.content ?? entry.content);
    // Selection precedes the first block and must not commit preview values to the chat.
    const snapshot = preset && recordPresetToggleValues(
      ctx.chatId, ctx.userId, preset.id, preset.promptVariables, preset.promptVariableDefaults, false,
    );
    const resolved = await deps.resolveReadonlyMany(contents, ctx.chatId, active?.card.character_id ?? ctx.characterId, ctx.userId, {
      cbsContext: true,
      ...(preset ? { ownedPreset: {
        toggles: snapshot?.values ?? {},
        overrides: snapshot?.overrides ?? {},
        defaults: parseRisuDefaultVariables(preset.metadata?.defaultVariables),
        jailbreakToggle: withPromptSwitches(preset.metadata, preset.promptVariables)?.promptSettings?.jailbreakToggle === true,
        userName: preset.userName,
        charName: preset.charName,
        personaText: preset.personaText,
        model: preset.model,
        authorsNote: resolveAuthorNoteMacro(note === active?.card.prompt_fields?.depthPrompt?.prompt ? '' : note, preset.metadata),
        frame: { messages: extractRisuMessageFrame(ctx.messages).messages, variables: preset.frameVariables ?? {} },
      } } : {}),
    });
    stamped.forEach((entry, index) => {
      const selectionContent = resolved[index];
      if (selectionContent !== undefined && selectionContent !== contents[index]) merge(entry.id, { selectionContent });
    });
  }

  for (const [sourceOrder, entry] of orderRisuLore(stamped, 'source').entries()) {
    const projection = recovered.get(entry.id);
    const effective = projection ?? entry;
    const preventRecursion = (effective.prevent_recursion && !entry.prevent_recursion) ||
      (settings?.disableRecursion && effective.extensions['_risu_recursive'] !== true);
    const prior = effective.extensions['_risu_prior_probabilities'];
    const probabilities = effective.use_probability && Array.isArray(prior) && prior.length && prior.every(Number.isFinite)
      ? [...prior as number[], effective.probability]
      : effective.use_probability && !entry.use_probability ? [effective.probability] : undefined;
    const placement: OwnedPlacement | undefined = mutations.get(entry.id)?.placement ?? placements.get(entry.id) ?? storedPlacement(entry, views.get(entry.id)!);
    // The host places depth lore before the prompt regex can empty a turn, and Risu does it after.
    const chatDepth = placement?.type === 'chat_depth' ? `${placement.direction}:${placement.depth}` : undefined;
    merge(entry.id, {
      ...(placement ? { placement: chatDepth ? { ...placement, ownerData: { ...placement.ownerData, chatDepth } } : placement } : {}),
      outputOrder: 'insertion',
      scan: {
        // An empty projection clears primary keys that an earlier import merged from additional_keys.
        ...(!entry.constant && (projection !== undefined || entry.key.length > 0)
          ? scanOptions(entry, ctx.messages.filter((message) => !message.is_greeting).length, defaultScanDepth, settings?.fullWordMatching ?? false, projection)
          : {}),
        sourceOrder,
        ...(preventRecursion ? { preventRecursion: true as const } : {}),
        ...(effective.exclude_recursion && !entry.exclude_recursion ? { excludeRecursion: true as const } : {}),
        ...(effective.priority !== entry.priority ? { priority: effective.priority } : {}),
        ...(probabilities ? { probabilities } : {}),
      },
    });
  }

  const notifyOnMatch: { id: string; tag: string }[] = [];
  if (!readOnly && ctx.userId) {
    const own: string[] = [];
    for (const write of outcome.stickyWrites) {
      if (views.get(write.entryId)!.hostKeyScan) notifyOnMatch.push({ id: write.entryId, tag: write.varName });
      else own.push(write.varName);
    }
    if (own.length) await persistSticky(own);
  }
  if (!readOnly) clearDecoratorBuffers(ctx.chatId);

  deps.log.info(
    `[decorators] owned preset chat=${ctx.chatId} entries=${ctx.entries.length} recovered=${recovered.size} ` +
      `disabled=${outcome.disabled.length} forced=${outcome.forced.length} mutated=${mutations.size} ` +
      `reasons=[${Object.entries(outcome.reasons).map(([name, count]) => `${name}:${count}`).join(',')}]`,
  );
  const result: OwnedWorldInfoResult = {
    ...(notifyOnMatch.length ? { notifyOnMatch } : {}),
    ...(additionalEntries.length ? { additionalEntries } : {}),
    ...(outcome.disabled.length ? { disabled: outcome.disabled } : {}),
    ...(outcome.forced.length ? { forced: outcome.forced } : {}),
    ...(mutations.size ? { mutated: [...mutations.values()] } : {}),
    ...(settings?.sourceTokenBudget !== undefined ? { activationOverrides: { sourceTokenBudget: settings.sourceTokenBudget } } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}
