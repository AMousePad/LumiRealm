import type { GenerationContextShape, LlmMessage } from '../adapters/spindle-extras.js';
type HostApi = import('lumiverse-spindle-types').SpindleAPI;
type MacroHandler = Parameters<HostApi['registerMacroInterceptor']>[0];
type InterceptHandler = import('lumiverse-spindle-types').InterceptorHandler;
type WorldInfoPlacement = (
  | import('lumiverse-spindle-types').WorldInfoInterceptorPlacementDTO
  | RisuPresetPlacement
  | { readonly type: 'outlet_only'; readonly slotName?: string }
) & { readonly ownerData?: Readonly<Record<string, string>> };
type WorldInfoMutation = Omit<NonNullable<import('lumiverse-spindle-types').WorldInfoInterceptorResultDTO['mutated']>[number], 'placement'> & {
  readonly placement?: WorldInfoPlacement;
  readonly scan?: {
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
  };
};
type MatchRequest = { readonly id: string; readonly tag: string };
type WorldInfoResult = Omit<import('lumiverse-spindle-types').WorldInfoInterceptorResultDTO, 'mutated'> & {
  readonly additionalEntries?: readonly import('lumiverse-spindle-types').WorldInfoInterceptorEntryDTO[];
  readonly mutated?: readonly WorldInfoMutation[];
  readonly notifyOnMatch?: readonly MatchRequest[];
};
declare const spindle: Omit<HostApi, 'registerInterceptor' | 'registerContextHandler' | 'registerMacroInterceptor' | 'registerWorldInfoInterceptor'> & {
  registerWorldInfoInterceptor(handler: (ctx: import('lumiverse-spindle-types').WorldInfoInterceptorCtxDTO) => Promise<WorldInfoResult | void>, priority: number): void;
  registerMacroInterceptor(
    handler: (ctx: Parameters<MacroHandler>[0] & {
      readonly sourceOwner?: { readonly extensionIdentifier: string };
      readonly assemblyId?: string;
    }) => ReturnType<MacroHandler> | Promise<string | void>,
    priority: number,
    options: { handlesOwnedSources: boolean },
  ): void;
  registerInterceptor(handler: (messages: Parameters<InterceptHandler>[0], context: Parameters<InterceptHandler>[1] & { frontendSessionId?: string; presetId?: string | null }, signal?: AbortSignal) => ReturnType<InterceptHandler>, priority: number, options: { required: boolean }): unknown;
  registerContextHandler(handler: (context: unknown, signal?: AbortSignal) => Promise<unknown>, priority: number, options: { timeoutMs: number; required: boolean }): void;
};

import type { ActiveCard } from '../interpreter/dispatch.js';
import type { StoredRisuCard } from '../payload/types.js';
import { runPipeline } from '../interpreter/evaluator/pipeline.js';
import type { VarReadRecorder } from '../interpreter/evaluator/context.js';
import { stripSetvarSpans, hasSetvarFamily } from '../interpreter/evaluator/strip-setvar.js';
import {
  runAtActionsForPhase,
  coerceAtActions,
  isRowlessAtAction,
} from '../interpreter/at-actions-runtime.js';
import { perfEnabled, perfRecord } from '../util/perf.js';
import {
  lookupMacroInterceptor,
  cacheMacroInterceptor,
  macroInterceptorCacheStats,
  fnv1a,
} from '../state/macro-interceptor-cache.js';
import { collectLegacyGlobals, readEffectiveGlobals } from '../state/toggle-preferences.js';
import {
  recordPresetToggleValues,
} from '../state/preset-toggle-values.js';
import {
  hasOwnedPresetCapability,
  isOwnedVerbatimPreset,
  parseRisuDefaultVariables,
  readLumirealmPresetMeta,
  type LumirealmPresetMetadata,
} from '../core/preset/owned-metadata.js';
import {
  evaluateOwnedPresetBlock,
  extractAuthorsNoteText,
  resolveAuthorNoteMacro,
  extractPositionPtFromActivatedEntries,
  mergeActivatedLore,
  orderRisuLore,
  extractRisuMessageFrame,
  type ActivatedWorldInfoEntryView,
  type OwnedPresetBlockEvalInput,
  type PromptBlockSnapshotView,
} from '../core/preset/runtime-evaluator.js';
import { prepareRisuMessageFrame, renderRisuHistory } from '../core/preset/risu-history.js';
import { rememberOurWrite } from '../state/recent-writes.js';
import { expectChatChange } from '../state/own-chat-change.js';
import { invalidateRecentFlush } from '../state/recent-flush-cache.js';
import { getActiveAssetIndexes } from '../interpreter/asset-cache.js';
import { getActiveLorebook } from '../state/lorebook-cache.js';
import { readCachedLocalLore } from '../state/local-lore.js';
import { lumiEntryToRisuLore } from '../state/lorebook-fetch.js';
import { readLocalLore } from '../interpreter/runtime/local-lore.js';
import { loreBookSchema } from '../core/schemas/lorebook.js';
import { pickHashRand } from '../risu-compat/risu-helpers.js';
import { readLoreDecorators } from '../core/mappers/lorebook-decorators.js';
import { mapLoreBookEntry } from '../core/mappers/lorebook.js';
import { getScreenDims } from '../interpreter/screen-dims-cache.js';
import { getCachedMessages } from '../interpreter/messages-cache.js';
import {
  getActiveCharacterImage,
  getActivePersonaImage,
} from '../interpreter/image-cache.js';
import {
  getDecoratorBuffers as readDecoratorBuffers,
  setDecoratorBuffers,
  clearDecoratorBuffers as clearDecoratorBuffer,
} from '../interpreter/decorator-buffers.js';
import { toRisuFirstMessageIndex } from '../interpreter/greeting-index.js';
import { userIdAls } from '../interpreter/runtime/als.js';
import { makeSpindleHost } from '../interpreter/spindle-host.js';
import type { FrontendLuaOperation } from '../frontend-lua/protocol.js';
import type { RisuCompatSettings } from '../state/settings-store.js';
import type { InjectAtPlan } from '../payload/lorebook-decorator-runtime.js';
import { buildRisuWorldInfoOverrides, descriptionPlacement, postEverythingPlacement, type RisuPresetPlacement } from '../payload/risu-world-info-depth-placement.js';
import {
  buildBackendPipelineInput,
  listLivePromptRegexScripts,
} from './prompt-regex-apply.js';
import type { RunnerDispatchResult } from './prompt-regex-runner-client.js';
import { formatRuleTimings } from '../display/regex-core.js';
import { applyRisuChatRanges } from './risu-chat-ranges.js';

export interface CreateLumiInterceptorsDeps {
  readonly executeFrontend: <T>(chatId: string, characterId: string, operation: FrontendLuaOperation, userId: string | undefined, sessionId: string | undefined, signal?: AbortSignal) => Promise<T>;
  readonly prepareTriggerContext: import('../state/readonly-resolver.js').ReadonlyResolver['prepareTriggerContext'];
  readonly activeCardByChat: Map<string, ActiveCard>;
  readonly captureUserId: (userId: string | undefined, where: string) => void;
  readonly isPromptRegexAuthoritative: (chatId: string) => boolean;
  readonly dispatchPromptRegex: (
    prebuilt: import('./prompt-regex-apply.js').PrebuiltPipelineInput,
    scripts: readonly import('../display/regex-core.js').RegexCoreScript[],
    messages: LlmMessage[],
    userId: string | undefined,
  ) => Promise<RunnerDispatchResult>;
  readonly ensureActiveCardForChat: (
    chatId: string,
    characterId: string | null,
    userId: string | undefined,
  ) => Promise<ActiveCard | null>;
  readonly getCachedSettingsSync: (userId: string | undefined) => RisuCompatSettings;
  readonly modulesByNamespaceFromCard: (
    card: StoredRisuCard,
  ) => Readonly<Record<string, readonly string[]>> | null;
  readonly resolveReadonly: (
    template: string,
    chatId: string,
    characterId: string,
    userId: string | undefined,
    opts?: { cbsContext?: boolean; rmVar?: boolean },
  ) => Promise<string>;
  readonly resolveReadonlyMany: (
    templates: readonly string[],
    chatId: string,
    characterId: string,
    userId: string | undefined,
    opts?: import('../state/readonly-resolver.js').LoreResolutionOptions,
  ) => Promise<readonly string[]>;
  readonly runMessageVarPass: (chatId: string, characterId: string, userId: string) => Promise<void>;
  readonly runBinding: (
    active: ActiveCard,
    chatId: string,
    binding: 'input' | 'start',
    userId: string | undefined,
    frontendSessionId?: string,
    signal?: AbortSignal,
  ) => Promise<{ stopSending: boolean }>;
  readonly log: {
    readonly info: (m: string) => void;
    readonly warn: (m: string) => void;
    readonly error: (m: string) => void;
    readonly trace: (m: string) => void;
    readonly debug: (m: string) => void;
  };
  readonly errMsg: (e: unknown) => string;
}

export interface LumiInterceptors {
  readonly registerAll: () => void;
}

function risuScanOptions(
  entry: import('lumiverse-spindle-types').WorldInfoInterceptorEntryDTO,
  messageCount: number,
  defaultDepth: number | null,
  fullWordMatching: boolean,
  recovered?: import('../core/lumiverse/types.js').LumiWorldBookEntry,
): NonNullable<WorldInfoMutation['scan']> {
  const keys = recovered ?? entry;
  const groups: Array<readonly string[]> = [];
  if (keys.selective && keys.keysecondary.length) groups.push(keys.keysecondary);
  const additional = keys.extensions['_risu_additional_keys'];
  if (Array.isArray(additional)) {
    for (const group of additional) {
      if (!Array.isArray(group) || !group.length || !group.every(key => typeof key === 'string' && key)) continue;
      // Legacy imports also copied the first additional group into the secondary keys.
      if (!groups.some(g => g.length === group.length && g.every((key, i) => key === group[i]))) groups.push(group);
    }
  }
  const excludedGroups: { keys: readonly string[]; all?: true }[] = [];
  let matchWholeWords = keys.match_whole_words === true ||
    (fullWordMatching && keys.extensions['_risu_match_partial_word'] !== true);
  const { active } = readLoreDecorators(keys.content, keys.extensions['_risu_decorators']);
  for (const { name, args } of active) {
    if (name === 'match_full_word' || name === 'match_partial_word') matchWholeWords = name === 'match_full_word';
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

function cardWorldInfoSettings(active: ActiveCard, ownsPreset: boolean) {
  const source = active.lumirealm.source?.card;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return;
  const root = source as Record<string, unknown>;
  const data = root['data'] && typeof root['data'] === 'object' && !Array.isArray(root['data'])
    ? root['data'] as Record<string, unknown> : root;
  const raw = data['character_book'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const { scan_depth, recursive_scanning, token_budget, extensions } = raw as Record<string, unknown>;
  // convertCharbook only installs loreSettings when all three fields are present.
  if (ownsPreset && (recursive_scanning == null || token_budget == null || scan_depth == null)) return;
  return {
    disableRecursion: recursive_scanning === false,
    sourceTokenBudget: ownsPreset && typeof token_budget === 'number' && Number.isSafeInteger(token_budget)
      ? Math.max(0, token_budget) : undefined,
    fullWordMatching: (extensions as Record<string, unknown> | undefined)?.['risu_fullWordMatching'] === true,
    scanDepth: ownsPreset && typeof scan_depth === 'number' && Number.isSafeInteger(scan_depth) ? scan_depth : null,
  };
}

// The host aborts a whole interceptor once its wall-clock budget passes
// (interceptor-pipeline.ts: DEFAULT_INTERCEPTOR_TIMEOUT_MS, 10s unless the
// manifest or the user's Spindle setting says otherwise) and keeps the
// pre-interceptor messages, so an overrun silently ships an un-mutated prompt.
// Stage marks make that overrun self-explaining at the default log level
// instead of leaving a bare timeout in the host console.
const SLOW_INTERCEPTOR_WARN_MS = 8_000;

interface StageTimer {
  mark(name: string): void;
  elapsed(): number;
  summary(): string;
}

function createStageTimer(): StageTimer {
  const t0 = Date.now();
  let prev = t0;
  const marks: string[] = [];
  return {
    mark(name: string): void {
      const now = Date.now();
      marks.push(`${name}=${now - prev}ms`);
      prev = now;
    },
    elapsed: () => Date.now() - t0,
    summary: () => marks.join(' '),
  };
}

export function createLumiInterceptors(deps: CreateLumiInterceptorsDeps): LumiInterceptors {
  const { log, errMsg, activeCardByChat } = deps;

  let diagInterceptorCall = 0;
  let mcpInFlight = 0;
  let mcpEnterSeq = 0;
  let lastMicCacheStatsAt = 0;

  function withMaybeUser<T>(userId: string | undefined, fn: () => Promise<T>): Promise<T> {
    return userId !== undefined ? (userIdAls.run(userId, fn) as Promise<T>) : fn();
  }

  function maybeEmitMicCacheStats(): void {
    const stats = macroInterceptorCacheStats();
    const lookups = stats.hits + stats.misses;
    if (lookups < 200) return;
    const now = Date.now();
    if (now - lastMicCacheStatsAt < 5_000) return;
    lastMicCacheStatsAt = now;
    const ratio = lookups > 0 ? Math.round((stats.hits / lookups) * 100) : 0;
    log.info(
      `[macro-interceptor-cache] size=${stats.size} hits=${stats.hits} misses=${stats.misses} ratio=${ratio}%`,
    );
  }

  function registerMacroInterceptor(): void {
    spindle.registerMacroInterceptor((ctx) => withMaybeUser(ctx.userId, async () => {
      const callId = ++diagInterceptorCall;
      const t0 = Date.now();
      const chatId = typeof ctx.env.chat?.id === 'string' ? (ctx.env.chat.id as string) : null;
      const activeBefore = chatId ? activeCardByChat.has(chatId) : false;
      const templateHead = ctx.template.slice(0, 120);
      const hasMarker = /★[A-Z_]+★|###[A-Z_]+###/.test(ctx.template);
      const chatEnv = ctx.env.chat as { id?: string; messageCount?: number; lastMessageId?: number };
      const sourceHint = (ctx as { sourceHint?: string }).sourceHint;
      const characterPromptSource = sourceHint?.startsWith('prompt_source:character.') === true;
      const ownedSource = ctx.sourceOwner?.extensionIdentifier === 'lumirealm';
      const envExtra = (ctx.env as { extra?: Record<string, unknown> }).extra;
      const promptBlock = (ctx.env as { promptBlock?: PromptBlockSnapshotView }).promptBlock;
      const presetMeta = readLumirealmPresetMeta(envExtra?.['presetMetadata']);
      const isOwnedPreset = ownedSource && (
        sourceHint === 'prompt_source:preset_block' ||
        sourceHint === 'prompt_source:preset_setting' ||
        sourceHint === 'prompt_source:preset_history' ||
        promptBlock !== undefined
      );
      if (isOwnedPreset && presetMeta?.mode === 'owned-verbatim' && !hasOwnedPresetCapability(spindle.host)) {
        throw new TypeError('Update Lumiverse to evaluate preset history and lore.');
      }
      const useOwnedPresetToggles = isOwnedPreset || (
        ownedSource && (isOwnedVerbatimPreset(envExtra?.['presetMetadata']) ||
          (!activeBefore && sourceHint?.startsWith('regex_script:') && typeof envExtra?.['presetId'] === 'string'))
      );
      log.trace(
        `macroInterceptor.enter #${callId} chat=${chatId ?? '<none>'} active_present=${activeBefore} ` +
          `commit=${ctx.commit} phase=${ctx.phase} sourceHint=${sourceHint ?? '<none>'} userId=${ctx.userId ?? '<none>'} ` +
          `owned=${ownedSource} ownedPreset=${isOwnedPreset} tmpl_len=${ctx.template.length} has_marker=${hasMarker} ` +
          `lumi_messageCount=${chatEnv?.messageCount ?? '?'} lumi_lastMessageId=${chatEnv?.lastMessageId ?? '?'} ` +
          `tmpl_head=${JSON.stringify(templateHead)}`,
      );

      if (!ownedSource && !characterPromptSource && !ctx.template.includes('{{')) {
        log.trace(`macroInterceptor.exit #${callId} path=no_cbs elapsed=${Date.now() - t0}ms`);
        return;
      }

      deps.captureUserId(ctx.userId, 'macroInterceptor');

      if (!chatId && !ownedSource) {
        log.trace(`macroInterceptor.exit #${callId} path=no_chat_id elapsed=${Date.now() - t0}ms`);
        return;
      }
      const prepareFrame = isOwnedPreset && sourceHint === 'prompt_source:preset_history' && envExtra?.['presetHistoryFrame'] === true;
      let rawActive = chatId ? activeCardByChat.get(chatId) : undefined;
      // A world book change can evict the card between the history frame and any later preset block.
      if (!rawActive && isOwnedPreset && chatId && ctx.userId && (prepareFrame || envExtra?.['preserveMessageSource'] !== false)) {
        const characterId = typeof envExtra?.['characterId'] === 'string' ? envExtra['characterId'] : null;
        rawActive = await deps.ensureActiveCardForChat(chatId, characterId, ctx.userId) ?? undefined;
      }
      if (!rawActive && !ownedSource) {
        log.warn(
          `macroInterceptor.exit #${callId} path=no_active_card chat=${chatId} ` +
            `elapsed=${Date.now() - t0}ms ⚠ falling back to Lumi native eval. ` +
            `activeCardByChat keys=[${[...activeCardByChat.keys()].map((k) => k.slice(0, 8)).join(',')}]`,
        );
        return;
      }
      if (rawActive && ctx.userId && rawActive.ownerUserId !== ctx.userId && !ownedSource) {
        log.warn(
          `macroInterceptor.exit #${callId} path=owner_mismatch chat=${chatId} ` +
            `cached=${rawActive.ownerUserId} ctx=${ctx.userId} elapsed=${Date.now() - t0}ms`,
        );
        return;
      }

      const active = rawActive && (!ctx.userId || rawActive.ownerUserId === ctx.userId)
        ? rawActive
        : undefined;
      const effectiveChatId = chatId ?? (typeof envExtra?.['characterId'] === 'string' ? `preview:${envExtra['characterId']}` : 'owned-preset');
      const ownerUserId = ctx.userId ?? active?.ownerUserId ?? '';
      const toggleSnapshot = recordPresetToggleValues(
        effectiveChatId,
        ownerUserId,
        envExtra?.['presetId'],
        envExtra?.['promptVariables'],
        envExtra?.['promptVariableDefaults'],
        !!chatId && ctx.commit !== false,
      );
      const legacyGlobals = collectLegacyGlobals({
        global: ctx.env.variables.global,
        local: ctx.env.variables.local,
        promptVariables: envExtra?.['promptVariables'],
      });
      // A standalone regex request can supply explicit values without a defaults table.
      const effectivePresetOverrides = useOwnedPresetToggles && !envExtra?.['promptVariableDefaults'] && envExtra?.['promptVariables']
        ? (toggleSnapshot?.values ?? {})
        : (toggleSnapshot?.overrides ?? {});
      const effectiveGlobals = ownerUserId && typeof spindle !== 'undefined' && spindle.userStorage
        ? await readEffectiveGlobals(
            ownerUserId,
            legacyGlobals,
            toggleSnapshot?.values ?? {},
            effectivePresetOverrides,
          )
        : { ...legacyGlobals, ...effectivePresetOverrides };

      const snapshot = Array.isArray(envExtra?.['activatedWorldInfoEntries'])
        ? envExtra['activatedWorldInfoEntries'] as readonly ActivatedWorldInfoEntryView[]
        : null;
      const activatedEntries = isOwnedPreset && snapshot ? mergeActivatedLore(snapshot) : snapshot;
      const resolvedPositionPt = activatedEntries !== null
        ? extractPositionPtFromActivatedEntries(activatedEntries)
        : isOwnedPreset ? undefined : readDecoratorBuffers(effectiveChatId)?.positionPt;
      const authorsNoteText = extractAuthorsNoteText(envExtra?.['authorsNote']);
      const presetDefaultVariables = parseRisuDefaultVariables(presetMeta?.defaultVariables);

      const micDynForKey = (ctx.env as { dynamicMacros?: Record<string, string> }).dynamicMacros;
      const micCtxKey = !ownedSource
        ? `${micDynForKey?.chat_index ?? ''}|${micDynForKey?.role ?? ''}|${chatEnv?.messageCount ?? ''}|${chatEnv?.lastMessageId ?? ''}|` +
          `${fnv1a(JSON.stringify(effectiveGlobals))}|${fnv1a(JSON.stringify(ctx.env.variables.chat))}|` +
          `${fnv1a(JSON.stringify(ctx.env.variables.local))}|${fnv1a(JSON.stringify(resolvedPositionPt ?? null))}|` +
          `${fnv1a(authorsNoteText)}|${fnv1a(presetMeta?.defaultVariables ?? '')}`
        : '';
      if (!ownedSource) {
        const hit = lookupMacroInterceptor(effectiveChatId, ctx.template, ctx.commit !== false, micCtxKey);
        if (hit !== null) {
          maybeEmitMicCacheStats();
          log.trace(
            `macroInterceptor.exit #${callId} path=cache_hit elapsed=${Date.now() - t0}ms ` +
              `tmpl_len=${ctx.template.length} out_len=${hit.result.length}`,
          );
          return { text: hit.result, touchedVars: hit.touchedVars, volatile: hit.volatile };
        }
      }

      const charCard = ctx.env.character as {
        name?: string;
        description?: string;
        personality?: string;
        scenario?: string;
        mesExamples?: string;
        mesExamplesRaw?: string;
        systemPrompt?: string;
        postHistoryInstructions?: string;
        creatorNotes?: string;
        persona?: string;
        firstMessage?: string;
        alternateGreetings?: readonly string[];
      };
      const envChat = ctx.env.chat as {
        id?: string;
        messageCount?: number;
        lastMessage?: string;
        lastUserMessage?: string;
        lastCharMessage?: string;
        lastMessageId?: number;
        greetingIndex?: number;
      };
      const envSystem = ctx.env.system as {
        model?: string;
        maxContext?: number;
      };
      const namesEnv = ctx.env.names as { user?: string; char?: string };

      const assetIndexes = chatId ? getActiveAssetIndexes(chatId) : undefined;
      const scriptstateDefaults = active?.card.risuPayload.scriptstate_defaults;
      const screenDims = getScreenDims(ctx.userId);
      const charImage = chatId ? getActiveCharacterImage(chatId) : undefined;
      const personaImage = getActivePersonaImage(ctx.userId);
      const envCharacterId = active?.card.character_id
        ?? (typeof envExtra?.['characterId'] === 'string' ? envExtra['characterId'] : '');

      const dynamicMacros = (ctx.env as { dynamicMacros?: Record<string, string> }).dynamicMacros;
      const dynChatIndex = dynamicMacros?.chat_index;
      const dynChatIndexNum = typeof dynChatIndex === 'string' && /^-?\d+$/.test(dynChatIndex)
        ? parseInt(dynChatIndex, 10) - 1
        : undefined;
      const dynRole = typeof dynamicMacros?.role === 'string' ? dynamicMacros.role : undefined;
      const envMessageFrame = Array.isArray(envExtra?.['messages'])
        ? extractRisuMessageFrame(envExtra['messages'])
        : null;
      const cachedMessages = chatId ? getCachedMessages(chatId) : null;
      const effectiveMessages = isOwnedPreset
        ? (envMessageFrame?.messages ?? cachedMessages ?? undefined)
        : (cachedMessages ?? envMessageFrame?.messages ?? undefined);
      const activeLore = active && chatId
        ? getActiveLorebook(chatId, (await readCachedLocalLore(spindle, chatId, ownerUserId)).map(lumiEntryToRisuLore))
        : [];
      if (ctx.template.includes('lorebook') || ctx.template.includes('{{#each')) {
        log.trace(`macroInterceptor #${callId}: lorebook entries=${activeLore.length} for chat=${effectiveChatId} (tmpl mentions lorebook/each)`);
      }

      const selectedFirstMessage = charCard.firstMessage || envMessageFrame?.greetingContent || '';
      const characterInput = {
        description: charCard.description ?? '',
        personality: charCard.personality ?? '',
        scenario: charCard.scenario ?? '',
        exampleDialogue: charCard.mesExamples ?? charCard.mesExamplesRaw ?? '',
        mainPrompt: charCard.systemPrompt ?? '',
        postHistoryInstructions: charCard.postHistoryInstructions ?? '',
        creatorNotes: charCard.creatorNotes ?? '',
        ...(authorsNoteText ? { authorsNote: authorsNoteText } : {}),
        firstMessage: selectedFirstMessage,
        alternateGreetings: charCard.alternateGreetings ?? [],
        selectedAlternateGreetingIndex: toRisuFirstMessageIndex(
          envChat.greetingIndex ?? envMessageFrame?.greetingIndex,
        ),
        selectedGreeting: selectedFirstMessage,
        ...(assetIndexes?.assets ? { additionalAssets: assetIndexes.assets } : {}),
        ...(assetIndexes?.emotions ? { emotionImages: assetIndexes.emotions } : {}),
        ...(charImage ? { image: charImage } : {}),
      };
      const chatInput = {
        ...(typeof envChat.messageCount === 'number' ? { messageCount: envChat.messageCount } : {}),
        ...(typeof envChat.lastMessage === 'string' ? { lastMessage: envChat.lastMessage } : {}),
        ...(typeof envChat.lastUserMessage === 'string' ? { lastUserMessage: envChat.lastUserMessage } : {}),
        ...(typeof envChat.lastCharMessage === 'string' ? { lastCharMessage: envChat.lastCharMessage } : {}),
        ...(typeof envChat.lastMessageId === 'number' ? { lastMessageId: envChat.lastMessageId } : {}),
        ...(effectiveMessages ? { messages: effectiveMessages } : {}),
      };
      const modulesByNs = active ? deps.modulesByNamespaceFromCard(active.card) : null;

      // Owned preset blocks evaluate via the dedicated runtime evaluator and return a bare string
      // so the host treats the output as opaque without second-pass macro reparsing.
      if (isOwnedPreset) {
        const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
        const blockMeta = promptBlock?.id ? presetMeta?.blockMeta?.[promptBlock.id] : undefined;
        const memory = envExtra?.['memory'] as { enabled?: boolean; formatted?: string } | undefined;
        const memoryContent = memory?.enabled && typeof memory.formatted === 'string' ? memory.formatted : '';
        const __ppT0 = perfEnabled() ? Date.now() : 0;
        const worldInfoEntryId = envExtra?.['worldInfoEntryId'];
        const worldInfo = typeof worldInfoEntryId === 'string'
          ? activatedEntries?.find(entry => entry.id === worldInfoEntryId)
          : undefined;
        if (worldInfoEntryId !== undefined && !worldInfo) {
          throw new TypeError('Owned preset requested an entry outside the activated World Info snapshot');
        }
        const input: OwnedPresetBlockEvalInput = {
          ...(worldInfo ? { worldInfoContent: worldInfo.content } : {}),
          template: ctx.template,
          ...(promptBlock ? { promptBlock } : {}),
          ...(blockMeta ? { blockMeta } : {}),
          presetMeta,
          chatId: effectiveChatId,
          ...(ctx.userId !== undefined ? { userId: ctx.userId } : {}),
          ...(envCharacterId ? { characterId: envCharacterId } : {}),
          userName: namesEnv.user ?? '',
          charName: namesEnv.char ?? charCard.name ?? '',
          personaText: charCard.persona ?? '',
          ...(personaImage ? { personaImage } : {}),
          authorsNote: authorsNoteText,
          ...(memoryContent ? { memoryContent } : {}),
          character: characterInput,
          chat: chatInput,
          variables: {
            local: ctx.env.variables.local,
            global: effectiveGlobals,
            chat: ctx.env.variables.chat,
          },
          ...(scriptstateDefaults && Object.keys(scriptstateDefaults).length > 0
            ? { scriptstateDefaults }
            : {}),
          system: {
            ...(typeof envSystem.model === 'string' ? { model: envSystem.model } : {}),
            ...(typeof envSystem.maxContext === 'number'
              ? { maxContext: envSystem.maxContext }
              : {}),
          },
          ...(screenDims ? { screenWidth: screenDims.width, screenHeight: screenDims.height } : {}),
          legacyMediaFindings: deps.getCachedSettingsSync(ctx.userId).legacyMediaFindings,
          lorebook: activeLore,
          ...(modulesByNs ? { modulesByNamespace: modulesByNs } : {}),
          ...(activatedEntries ? { activatedEntries } : {}),
          positionPt: resolvedPositionPt ?? {},
          recorder,
        };
        if (sourceHint === 'prompt_source:preset_history') {
          const render = prepareFrame ? prepareRisuMessageFrame : renderRisuHistory;
          const history = render(input, envExtra?.['presetHistoryTurns']);
          return { text: '', history, volatile: true };
        }
        const resolved = evaluateOwnedPresetBlock(input);
        if (__ppT0) perfRecord('cbs.runPipeline', Date.now() - __ppT0);
        log.trace(
          `macroInterceptor.exit #${callId} path=owned_preset elapsed=${Date.now() - t0}ms ` +
            `block=${promptBlock?.id ?? '<none>'} in_len=${ctx.template.length} out_len=${resolved.length}`,
        );
        return resolved;
      }

      let resolved: string;
      const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
      const __ppT0 = perfEnabled() ? Date.now() : 0;
      try {
        resolved = runPipeline({
          template: ctx.template,
          reparseMacroResults: !ownedSource,
          phase: ctx.commit ? 'commit' : 'display',
          chatId: effectiveChatId,
          ...(ctx.userId !== undefined ? { userId: ctx.userId } : {}),
          ...(dynChatIndexNum !== undefined ? { currentMessageIndexOverride: dynChatIndexNum } : {}),
          ...(dynRole !== undefined ? { currentMessageRoleOverride: dynRole } : {}),
          ...(envCharacterId ? { characterId: envCharacterId } : {}),
          userName: namesEnv.user ?? '',
          charName: namesEnv.char ?? charCard.name ?? '',
          ...(charCard.persona ? { personaText: charCard.persona } : {}),
          ...(personaImage ? { personaImage } : {}),
          character: characterInput,
          chat: chatInput,
          variables: {
            local: ctx.env.variables.local,
            global: effectiveGlobals,
            chat: ctx.env.variables.chat,
          },
          system: {
            ...(typeof envSystem.model === 'string' ? { model: envSystem.model } : {}),
            ...(typeof envSystem.maxContext === 'number'
              ? { maxContext: envSystem.maxContext }
              : {}),
          },
          ...(scriptstateDefaults && Object.keys(scriptstateDefaults).length > 0
            ? { scriptstateDefaults }
            : {}),
          ...(Object.keys(presetDefaultVariables).length > 0
            ? { presetDefaultVariables }
            : {}),
          ...(screenDims ? { screenWidth: screenDims.width, screenHeight: screenDims.height } : {}),
          legacyMediaFindings: deps.getCachedSettingsSync(ctx.userId).legacyMediaFindings,
          lorebook: activeLore,
          ...(modulesByNs ? { modulesByNamespace: modulesByNs } : {}),
          ...(resolvedPositionPt ? { positionPt: resolvedPositionPt } : {}),
        }, { recorder });
      } catch (err) {
        if (ownedSource) {
          throw err;
        }
        log.warn(`macroInterceptor: runPipeline threw chat=${effectiveChatId} phase=${ctx.phase}: ${errMsg(err)}. Passing through.`);
        return;
      }
      if (__ppT0) perfRecord("cbs.runPipeline", Date.now() - __ppT0);

      const resolvedMarker = /★[A-Z_]+★|###[A-Z_]+###/.exec(resolved)?.[0] ?? null;
      const stillHasRaw = resolved.includes('{{');

      const touchedVars = [...recorder.touched];
      if (!ownedSource) {
        cacheMacroInterceptor(effectiveChatId, ctx.template, ctx.commit !== false, micCtxKey, resolved, touchedVars, recorder.volatile);
        maybeEmitMicCacheStats();
      }
      if (resolved === ctx.template) {
        log.trace(
          `macroInterceptor.exit #${callId} path=unchanged_passthrough elapsed=${Date.now() - t0}ms ` +
            `tmpl_len=${ctx.template.length} marker=${resolvedMarker ?? 'none'}`,
        );
        return { text: resolved, touchedVars, volatile: recorder.volatile };
      }
      // Doc-boundary normalize is NOT applied here. macroInterceptor fires for both replace_string and find_regex, and wrapping a find_regex would break compilation.
      log.trace(
        `macroInterceptor.exit #${callId} path=resolved elapsed=${Date.now() - t0}ms ` +
          `in_len=${ctx.template.length} out_len=${resolved.length} ` +
          `marker=${resolvedMarker ?? 'none'} still_has_raw_cbs=${stillHasRaw} ` +
          `out_head=${JSON.stringify(resolved.slice(0, 120))}`,
      );
      // Panel-shape diagnostics: emit a single fingerprint line when the resolved output looks like a status/sys panel wrapper.
      if (resolved.length > 200) {
        const panelMatches = resolved.match(/<div[^>]*class="[^"]*(?:sys-backdrop|sys-panel|status-?panel)[^"]*"/g);
        if (panelMatches && panelMatches.length > 0) {
          log.info(
            `[panel-shape] callId=${callId} commit=${ctx.commit} count=${panelMatches.length} ` +
              `out_len=${resolved.length} ` +
              `head=${JSON.stringify(resolved.slice(0, 60))} ` +
              `tail=${JSON.stringify(resolved.slice(-60))}`,
          );
        }
      }
      return { text: resolved, touchedVars, volatile: recorder.volatile };
    }), 100, { handlesOwnedSources: true });
    log.info('macroInterceptor: registered at priority=100');
  }

  function registerMessageContentProcessor(): void {
    spindle.registerMessageContentProcessor((ctx) => withMaybeUser(ctx.userId, async () => {
      // Gate only on "is this a Risu-imported chat?". Risu's semantic runs the pipeline always, with `resolved === ctx.content` as the short-circuit.
      const tStart = Date.now();
      const seq = ++mcpEnterSeq;
      const enteredAt = ++mcpInFlight;
      log.trace(
        `messageContentProcessor.enter #${seq} chat=${ctx.chatId} origin=${ctx.origin} msg=${ctx.messageId ?? '<new>'} raw_len=${ctx.content.length} inflight=${enteredAt}`,
      );
      try {
        deps.captureUserId(ctx.userId, 'messageContentProcessor');
        const tA = Date.now();
        const active = await deps.ensureActiveCardForChat(ctx.chatId, null, ctx.userId);
        const tB = Date.now();
        if (!active) {
          log.trace(
            `messageContentProcessor.exit #${seq} path=skip-not-lumirealm chat=${ctx.chatId} ensure=${tB - tA}ms total=${Date.now() - tStart}ms`,
          );
          return;
        }

        if (ctx.origin === 'render') return;

        // Write-time origins hold raw post-unbake (body macros resolve at the render origin), and we run editoutput @@-actions and the doc-boundary normalize so DOMPurify keeps leading style blocks.
        const isUserMessage = ctx.isUser;
        const isGreeting = ctx.extra?.['greeting'] === true;
        const atActions = coerceAtActions(
          active.card.risuPayload.at_actions,
        ).filter(isRowlessAtAction);
        let working = ctx.content;
        if (atActions.length > 0 && !isUserMessage) {
          try {
            const atApi = makeSpindleHost({
              chatId: ctx.chatId,
              characterId: active.card.character_id,
              userId: ctx.userId,
            });
            working = await runAtActionsForPhase(atActions, 'editoutput', working, {
              api: atApi,
              chatIndex: isGreeting ? -1 : 0,
              role: 'assistant',
            });
          } catch (err) {
            log.warn(
              `messageContentProcessor: at-actions editoutput threw: ${errMsg(err)}. ` +
                `Continuing with pre-action content.`,
            );
          }
        }

        // Persisted content is stored verbatim, Risu-parity. Doc-shape
        // normalization here destroyed card pseudo-markup like <title> for good.
        const finalContent = working;

        if (finalContent === ctx.content) {
          log.trace(
            `messageContentProcessor.exit #${seq} path=noop chat=${ctx.chatId} origin=${ctx.origin} msg=${ctx.messageId ?? '<new>'} ensure=${tB - tA}ms total=${Date.now() - tStart}ms`,
          );
          return;
        }
        if (ctx.messageId) rememberOurWrite(ctx.chatId, ctx.messageId, finalContent);
        log.trace(
          `messageContentProcessor.exit #${seq} path=transformed chat=${ctx.chatId} origin=${ctx.origin} msg=${ctx.messageId ?? '<new>'} raw_len=${ctx.content.length} final_len=${finalContent.length} ensure=${tB - tA}ms total=${Date.now() - tStart}ms`,
        );
        return { content: finalContent };
      } finally {
        mcpInFlight--;
      }
    }), 100);
    log.info('messageContentProcessor: registered');
  }

  function registerInterceptor(): void {
    spindle.registerInterceptor(async (messages, ctx, signal) => {
      const { chatId, userId } = ctx;
      const cached = activeCardByChat.get(chatId);
      if (cached && cached.ownerUserId !== userId) {
        log.warn(
          `interceptor: owner mismatch chat=${chatId} cached=${cached.ownerUserId} ctx=${userId}, skipping`,
        );
        return messages;
      }
      const active = cached ?? await deps.ensureActiveCardForChat(
        chatId,
        ctx.characterId,
        userId,
      );
      if (!active) {
        if (deps.isPromptRegexAuthoritative(chatId)) {
          log.error(
            `interceptor: chat=${chatId} is prompt-regex owned (host skipped its pass) but no active card resolved — shipping an UN-REGEX'd prompt.`,
          );
        }
        return applyRisuChatRanges(messages, ctx.presetMetadata);
      }

      return userIdAls.run(userId, async () => {
        let out: LlmMessage[] = messages;
        const stage = createStageTimer();

        const dryRun = ctx.isDryRun === true || ('dryRun' in ctx && ctx.dryRun === true);
        try {
          if (!dryRun) await deps.runMessageVarPass(chatId, active.card.character_id, userId);
        } catch (err) {
          log.warn(`interceptor.runMessageVarPass threw chat=${chatId}: ${errMsg(err)}`);
        }
        stage.mark('messageVarPass');
        const owned = isOwnedVerbatimPreset({ lumirealm: ctx.presetMetadata });
        out = out.map((m) => {
          // Risu runs variable writes on chat.message, excluding the separate firstMessage and prompt blocks.
          if (owned && (!m.__isChatHistory || ('__isHistoryGreeting' in m && m.__isHistoryGreeting === true))) return m;
          if (typeof m.content === 'string') {
            if (!hasSetvarFamily(m.content)) return m;
            return { ...m, content: stripSetvarSpans(m.content, () => '').text };
          }
          let changed = false;
          const content = m.content.map((part) => {
            if (part.type !== 'text' || !hasSetvarFamily(part.text)) return part;
            changed = true;
            return { ...part, text: stripSetvarSpans(part.text, () => '').text };
          });
          return changed ? { ...m, content } : m;
        });
        stage.mark('stripSetvar');

        if (deps.isPromptRegexAuthoritative(chatId)) {
          try {
            const regexStart = Date.now();
            const activePresetId = typeof ctx.presetId === 'string'
              ? ctx.presetId
              : ctx.presetId === null
              ? null
              : undefined;
            const scripts = await listLivePromptRegexScripts(
              active.card.character_id,
              chatId,
              userId,
              activePresetId,
            );
            if (scripts.length > 0) {
              const listed = Date.now();
              const prebuilt = await buildBackendPipelineInput(
                chatId,
                active.card.character_id,
                userId,
                {
                  activeCardByChat,
                  getCachedSettingsSync: deps.getCachedSettingsSync,
                  modulesByNamespaceFromCard: deps.modulesByNamespaceFromCard,
                  log,
                  errMsg,
                },
                ctx.personaId ?? undefined,
              );
              const target = out === messages ? out.slice() : out;
              const built = Date.now();
              const result = await deps.dispatchPromptRegex(prebuilt, scripts, target, userId);
              if (result.ruleMs) {
                const ruleMs = result.ruleMs;
                log.debug(
                  `interceptor.promptRegex.timing chat=${chatId} list=${listed - regexStart}ms prebuilt=${built - listed}ms ` +
                    `runner=${Date.now() - built}ms regex=${ruleMs.reduce((sum, ms) => sum + ms, 0).toFixed(1)}ms ` +
                    `top=[${formatRuleTimings(scripts.map((script, index) => [script.name ?? `#${index}`, ruleMs[index] ?? 0] as const))}]`,
                );
              }
              if (result.ok && result.changed) {
                log.info(
                  `interceptor.promptRegex: chat=${chatId} applied scripts=${scripts.length} messages=${result.messages.length} (via runner)`,
                );
                out = result.messages;
              }
            }
          } catch (err) {
            log.error(
              `interceptor.promptRegex threw for prompt-regex-owned chat=${chatId} (host skipped its pass): ` +
                `${errMsg(err)}. Shipping an UN-REGEX'd prompt.`,
            );
          }
        }
        stage.mark('promptRegex');
        // Risu slices its chat list after prompt regex and before editRequest triggers see the request.
        out = applyRisuChatRanges(out, ctx.presetMetadata);

        // An owned block already applied its selected inject_at entries before CBS.
        const buffers = dryRun || owned ? undefined : readDecoratorBuffers(chatId);
        if (buffers && buffers.injectAt.length > 0) {
          const character = await spindle.characters
            .get(active.card.character_id, userId)
            .catch(() => null);
          const persona = await spindle.personas.getActive(userId).catch(() => null);
          const authorsNote = (() => {
            const meta = active.card.risuPayload.extra as
              | { authors_note?: { content?: unknown } }
              | undefined;
            const c = meta?.authors_note?.content;
            return typeof c === 'string' ? c : '';
          })();
          // Slot to identifier-text map for system messages. Anchors are imperfect since Lumi merges multiple sources into one block.
          const slotText: Record<string, string> = {};
          const charDesc = (character as { description?: unknown } | null)?.description;
          if (typeof charDesc === 'string' && charDesc.length > 0) slotText['description'] = charDesc;
          const charPersona = (character as { persona?: unknown } | null)?.persona;
          if (typeof charPersona === 'string' && charPersona.length > 0) slotText['persona'] = charPersona;
          const charScenario = (character as { scenario?: unknown } | null)?.scenario;
          if (typeof charScenario === 'string' && charScenario.length > 0) slotText['scenario'] = charScenario;
          const charSysPrompt = (character as { system_prompt?: unknown } | null)?.system_prompt;
          if (typeof charSysPrompt === 'string' && charSysPrompt.length > 0) slotText['main'] = charSysPrompt;
          const charPostHist = (character as { post_history_instructions?: unknown } | null)?.post_history_instructions;
          if (typeof charPostHist === 'string' && charPostHist.length > 0) {
            slotText['globalNote'] = charPostHist;
            // Risu's jailbreak and cot cards both consume globalNote-like content.
            slotText['jailbreak'] = charPostHist;
            slotText['cot'] = charPostHist;
          }
          const personaDesc = (persona as { description?: unknown } | null)?.description;
          if (typeof personaDesc === 'string' && personaDesc.length > 0 && !slotText['persona']) {
            slotText['persona'] = personaDesc;
          }
          if (authorsNote.length > 0) slotText['authornote'] = authorsNote;

          const { applyInjectAtToMessages } = await import(
            '../payload/lorebook-decorator-runtime.js'
          );
          const applyResult = applyInjectAtToMessages(
            out,
            buffers.injectAt as readonly InjectAtPlan[],
            slotText,
          );
          out = applyResult.messages.slice();
          if (
            applyResult.mutationCount > 0 ||
            applyResult.synthesizedCount > 0 ||
            applyResult.fallbackAppendCount > 0
          ) {
            log.info(
              `[decorators] injectAt applied chat=${chatId} ` +
                `mutations=${applyResult.mutationCount}/${buffers.injectAt.length} ` +
                `synthesized=${applyResult.synthesizedCount} ` +
                `fallback_append=${applyResult.fallbackAppendCount}`,
            );
          }
          if (buffers.positionPt && Object.keys(buffers.positionPt).length > 0) {
            setDecoratorBuffers(chatId, { injectAt: [], positionPt: buffers.positionPt });
          } else {
            clearDecoratorBuffer(chatId);
          }
        }
        stage.mark('injectAt');

        if (!dryRun && active.card.risuPayload.triggers.length > 0) {
          out = await deps.executeFrontend<LlmMessage[]>(chatId, active.card.character_id,
            { kind: 'intercept', messages: out, generationType: ctx.generationType }, userId, ctx.frontendSessionId, signal);
        }
        stage.mark('frontendLua');

        const interceptorMs = stage.elapsed();
        if (interceptorMs >= SLOW_INTERCEPTOR_WARN_MS) {
          log.warn(`interceptor slow chat=${chatId} total=${interceptorMs}ms stages=[${stage.summary()}]`);
        }

        return out;
      });
    }, 100, { required: true });
    log.info('interceptor: registered (editInput + editRequest)');
  }

  function registerContextHandler(): void {
    spindle.registerContextHandler(async (contextRaw, signal) => {
      const ctx = (contextRaw ?? {}) as GenerationContextShape;
      const chatId = typeof ctx.chatId === 'string' ? ctx.chatId : null;
      if (!chatId || ctx.dryRun !== false) return contextRaw;

      const userId = typeof ctx.userId === 'string' && ctx.userId.length > 0
        ? ctx.userId
        : null;
      if (!userId) return contextRaw;
      let active: ActiveCard | null | undefined = activeCardByChat.get(chatId);
      if (active && active.ownerUserId !== userId) {
        log.warn(`contextHandler: owner mismatch chat=${chatId} cached=${active.ownerUserId} ctx=${userId}, skipping`);
        return contextRaw;
      }
      if (!active) {
        active = await deps.ensureActiveCardForChat(chatId, null, userId);
        if (!active) return contextRaw;
      }
      const card: ActiveCard = active;

      return userIdAls.run(userId, async () => {
        let stopSending = false;
        // Request triggers run later against the fully assembled outbound array.
        if (ctx.generationType === 'normal') {
          const r = await deps.runBinding(card, chatId, 'input', userId, ctx.frontendSessionId, signal);
          stopSending = stopSending || r.stopSending;
        }
        const rStart = await deps.runBinding(card, chatId, 'start', userId, ctx.frontendSessionId, signal);
        stopSending = stopSending || rStart.stopSending;

        if (stopSending) {
          log.info(`contextHandler: stopSending chat=${chatId}, cancelling generation`);
          return { ...(contextRaw as Record<string, unknown>), cancelGeneration: true };
        }
        return contextRaw;
      });
    }, 100, { timeoutMs: 30_000, required: true });
    log.info('contextHandler: registered (input + start, pre-assembly, 30s budget)');
  }

  async function persistSticky(chatId: string, userId: string, names: readonly string[], value: '1' | 'true') {
    const chat = await spindle.chats.get(chatId, userId);
    const meta = (chat?.metadata ?? {}) as Record<string, unknown>;
    const cv = (meta['chat_variables'] && typeof meta['chat_variables'] === 'object'
      ? { ...(meta['chat_variables'] as Record<string, unknown>) }
      : {}) as Record<string, unknown>;
    let changed = 0;
    for (const name of names) {
      if (cv[name] === value) continue;
      cv[name] = value;
      changed++;
    }
    if (!changed) return;
    expectChatChange(chatId);
    await spindle.chats.update(chatId, { metadata: { ...meta, chat_variables: cv } as never }, userId);
    invalidateRecentFlush(chatId);
    log.info(`[decorators] sticky_writes chat=${chatId} count=${changed}/${names.length}`);
  }

  function registerWorldInfoInterceptor(): void {
    log.info(`[decorators] registerWorldInfoInterceptor wired at boot`);
    spindle.registerWorldInfoInterceptor((ctx) => withMaybeUser(ctx.userId, async () => {
      const readOnly = ctx.purpose === 'query' || ('dryRun' in ctx && ctx.dryRun === true);
      const receipt = ctx as typeof ctx & { ownsPreset?: true; matchedTags?: readonly string[] };
      if (receipt.ownsPreset && receipt.matchedTags) {
        if (readOnly) return;
        if (!ctx.userId || !receipt.matchedTags.every(tag => /^__internal_(ka|da)_/.test(tag))) {
          throw new Error('Invalid world info activation receipt');
        }
        await persistSticky(ctx.chatId, ctx.userId, receipt.matchedTags, 'true');
        return;
      }
      const active = activeCardByChat.get(ctx.chatId)
        ?? (ctx.userId ? await deps.ensureActiveCardForChat(ctx.chatId, null, ctx.userId) : null);
      if (active && ctx.userId && active.ownerUserId !== ctx.userId) return;
      const additionalEntries = active && active.card.character_id === ctx.characterId
        ? readLocalLore(ctx.chatMetadata).map((entry, index) => {
          const parsed = loreBookSchema.parse(entry);
          const stateId = parsed.id ?? String(pickHashRand(5555, parsed.content));
          const mapped = mapLoreBookEntry(parsed, 'chat-local', new Map(), 0, () => JSON.stringify([stateId, index]), index);
          return { ...mapped, book_source: 'chat' as const,
            extensions: { ...mapped.extensions, _risu_chat_local: true, _risu_state_id: stateId } };
        }) : [];
      ctx = { ...ctx, entries: [...ctx.entries, ...additionalEntries] };
      const owner = ctx as typeof ctx & {
        ownsPreset?: true;
        ownedPreset?: {
          id: string;
          metadata?: LumirealmPresetMetadata;
          promptVariables: Record<string, unknown>;
          promptVariableDefaults: Record<string, unknown>;
          userName: string;
          charName: string;
          personaText: string;
          model: string;
          frameVariables?: Readonly<Record<string, string>>;
        };
      };
      const ownsPreset = owner.ownsPreset === true;
      const hasDecoratorEntries = ctx.entries.some((e) => {
        const stash = e.extensions?.['_risu_decorators'];
        return (Array.isArray(stash) && stash.length > 0)
          || (ownsPreset && typeof e.content === 'string' && e.content.trimStart().startsWith('@@'));
      });
      const selectionEntries = ctx.entries.filter(
        (e) => typeof e.extensions?.['_risu_source_hash'] === 'string',
      );
      if (!hasDecoratorEntries && selectionEntries.length === 0 && !active) {
        log.trace(`[decorators] worldInfoInterceptor skip chat=${ctx.chatId}: not a Risu chat, no stamped entries`);
        return;
      }
      const settings = active && cardWorldInfoSettings(active, ownsPreset);
      const defaultScanDepth = settings?.scanDepth ?? ctx.activationSettings.globalScanDepth;
      const disableRecursion = !ownsPreset && settings?.disableRecursion;
      const activationOverrides = disableRecursion || settings?.sourceTokenBudget !== undefined ? {
        ...(disableRecursion ? { disableRecursion: true as const } : {}),
        ...(settings?.sourceTokenBudget !== undefined ? { sourceTokenBudget: settings.sourceTokenBudget } : {}),
      } : undefined;
      const { placements: runtimePlacements, recovered } = active
        ? buildRisuWorldInfoOverrides(active, ctx.entries, readLocalLore(ctx.chatMetadata), ownsPreset)
        : { placements: new Map(), recovered: new Map() };
      log.info(
        `[decorators] worldInfoInterceptor ENTER chat=${ctx.chatId} entries=${ctx.entries.length}`,
      );
      const verbose = (() => {
        try {
          const env = (globalThis as { Bun?: { env?: Record<string, string | undefined> } }).Bun?.env;
          return env?.RISU_COMPAT_VERBOSE === '1';
        } catch { return false; }
      })();
      const { runWorldInfoInterceptor, hasAfterDescriptionPosition } = await import('../payload/lorebook-decorator-runtime.js');
      const verboseFn = verbose ? (m: string) => log.info(`[decorators] ${m}`) : undefined;
      // Pre-pass diagnostics: count entries that look like decorator carriers so we always emit a single line when any are present.
      let stashedDecCount = 0;
      let inlineDecCount = 0;
      for (const e of ctx.entries) {
        const stash = e.extensions?.['_risu_decorators'];
        if (Array.isArray(stash) && stash.length > 0) {
          stashedDecCount += 1;
        } else if (typeof e.content === 'string' && e.content.startsWith('@@')) {
          inlineDecCount += 1;
        }
      }
      const messageCount = ownsPreset ? ctx.messages.filter(m => !m.is_greeting).length : 0;
      const deferPositionPtToHost = ownsPreset && hasOwnedPresetCapability(
        typeof spindle !== 'undefined' ? (spindle as { host?: { capabilities?: Record<string, unknown> } }).host : undefined,
      );
      const outcome = runWorldInfoInterceptor(
        {
          entries: ctx.entries.map((e) => {
            const hostKeyScan = ownsPreset && typeof e.extensions?.['_risu_source_hash'] === 'string';
            const source = recovered.get(e.id) ?? e;
            const force = source.disabled && !e.disabled ? false
              : hostKeyScan && source.constant ? source.extensions['_risu_force_activate'] : undefined;
            return {
              id: e.id,
              disabled: e.disabled,
              hostKeyScan,
              ...(typeof force === 'boolean' ? { forceActivation: force } : {}),
              ...(hostKeyScan && e.constant && e.use_probability && e.probability <= 0 ? { zeroProbability: true } : {}),
              ...(ownsPreset && source.scan_depth != null ? { scanDepth: source.scan_depth } : {}),
              comment: typeof e.comment === 'string' ? e.comment : '',
              key: Array.isArray(e.key) ? e.key : [],
              keysecondary: Array.isArray(e.keysecondary) ? e.keysecondary : [],
              content: typeof source.content === 'string' ? source.content : '',
              storedContent: e.content,
              priority: typeof e.priority === 'number' ? e.priority : 0,
              extensions: e.extensions,
            };
          }),
          messages: ctx.messages.map((m) => ({
            role: m.role,
            content: m.content,
            is_user: m.is_user,
            is_greeting: m.is_greeting,
            ...(m.greeting_index !== undefined ? { greeting_index: m.greeting_index } : {}),
          })),
          chatTurn: ctx.chatTurn,
          ...(ownsPreset ? { risuChatLength: messageCount + 1 } : {}),
          chatMetadata: ctx.chatMetadata,
          defaultScanDepth,
        },
        verboseFn,
        { deferPositionPtToHost },
      );
      const outcomeContentById = new Map(
        outcome.mutated.map((mutation) => [mutation.entryId, mutation.content]),
      );
      const selectionMutations = new Map<string, string>();
      const preset = ownsPreset ? owner.ownedPreset : undefined;
      if ((active || preset) && ctx.userId && selectionEntries.length > 0) {
        const sourceContents = selectionEntries.map(
          (entry) => outcomeContentById.get(entry.id) ?? entry.content,
        );
        // Selection precedes the first block and must not commit preview values to the chat.
        const snapshot = preset && recordPresetToggleValues(
          ctx.chatId, ctx.userId, preset.id, preset.promptVariables, preset.promptVariableDefaults, false,
        );
        const resolvedContents = await deps.resolveReadonlyMany(
          sourceContents,
          ctx.chatId,
          active?.card.character_id ?? ctx.characterId,
          ctx.userId,
          {
            cbsContext: true,
            ...(preset ? { ownedPreset: {
              toggles: snapshot?.values ?? {},
              overrides: snapshot?.overrides ?? {},
              defaults: parseRisuDefaultVariables(preset.metadata?.defaultVariables),
              jailbreakToggle: preset.metadata?.promptSettings?.jailbreakToggle === true,
              userName: preset.userName,
              charName: preset.charName,
              personaText: preset.personaText,
              model: preset.model,
              authorsNote: resolveAuthorNoteMacro(extractAuthorsNoteText(ctx.chatMetadata?.['authors_note']), preset.metadata),
              frame: {
                messages: extractRisuMessageFrame(ctx.messages).messages, variables: preset.frameVariables ?? {},
              },
            } } : {}),
          },
        );
        for (let i = 0; i < selectionEntries.length; i += 1) {
          const entry = selectionEntries[i]!;
          const sourceContent = sourceContents[i]!;
          const resolvedContent = resolvedContents[i];
          if (resolvedContent !== undefined && resolvedContent !== sourceContent) {
            selectionMutations.set(entry.id, resolvedContent);
          }
        }
      }
      if (stashedDecCount + inlineDecCount > 0 || outcome.positionPt.length > 0 || outcome.injectAt.length > 0) {
        const ptNames = outcome.positionPt.map((p) => `${p.name}(${p.content.length})`).join(',');
        const injAtLocs = outcome.injectAt.map((p) => `${p.loc}/${p.operation}`).join(',');
        // Load-bearing pipeline-state line for triaging "decorator silently not firing" without forcing the user to flip their toggle.
        log.info(
          `[decorators] worldInfoInterceptor chat=${ctx.chatId} ` +
            `entries_in=${ctx.entries.length} ` +
            `dec_carriers=stashed:${stashedDecCount}+inline:${inlineDecCount} ` +
            `outcome: disabled=${outcome.disabled.length} forced=${outcome.forced.length} ` +
            `mutated=${outcome.mutated.length} stickyWrites=${outcome.stickyWrites.length} ` +
            `positionPt=[${ptNames}] injectAt=[${injAtLocs}]`,
        );
      }

      const notifyOnMatch: MatchRequest[] = [];
      if (!readOnly && ctx.userId && outcome.stickyWrites.length) {
        const owned = new Set(ownsPreset ? selectionEntries.map(e => e.id) : []);
        const legacy: string[] = [];
        for (const write of outcome.stickyWrites) {
          if (owned.has(write.entryId)) notifyOnMatch.push({ id: write.entryId, tag: write.varName });
          else legacy.push(write.varName);
        }
        if (legacy.length) {
          try {
            await persistSticky(ctx.chatId, ctx.userId, legacy, '1');
          } catch (err) {
            log.warn(`[decorators] sticky_writes failed chat=${ctx.chatId}: ${errMsg(err)}`);
          }
        }
      }

      // Stash Tier 3 cross-hook data for registerInterceptor (injectAt) and the position macro (positionPt). Each generation overwrites with a 60s TTL safety net.
      if (!readOnly && (outcome.injectAt.length > 0 || outcome.positionPt.length > 0)) {
        const positionPt: Record<string, string> = {};
        for (const p of outcome.positionPt) positionPt[p.name] = p.content;
        setDecoratorBuffers(ctx.chatId, {
          injectAt: outcome.injectAt,
          positionPt,
        });
        log.info(
          `[decorators] tier3_buffer chat=${ctx.chatId} ` +
            `injectAt=${outcome.injectAt.length} ` +
            `positionPt=${outcome.positionPt.length}`,
        );
      } else if (!readOnly) {
        // No Tier 3 plans this turn. Drop stale buffer so post-assembly doesn't apply ghosts.
        clearDecoratorBuffer(ctx.chatId);
      }

      if (outcome.disabled.length > 0 || outcome.forced.length > 0 || outcome.mutated.length > 0) {
        const reasons = Object.entries(outcome.reasons)
          .map(([n, c]) => `${n}:${c}`)
          .join(',');
        log.info(
          `[decorators] chat=${ctx.chatId} entries=${ctx.entries.length} ` +
            `disabled=${outcome.disabled.length} forced=${outcome.forced.length} ` +
            `mutated=${outcome.mutated.length} sticky_writes=${outcome.stickyWrites.length} ` +
            `reasons=[${reasons}]`,
        );
      }
      if (
        outcome.disabled.length === 0 &&
        outcome.forced.length === 0 &&
        outcome.mutated.length === 0 &&
        selectionMutations.size === 0 &&
        runtimePlacements.size === 0 &&
        selectionEntries.length === 0 &&
        activationOverrides === undefined && additionalEntries.length === 0
      ) return;
      const result: {
        additionalEntries?: readonly import('lumiverse-spindle-types').WorldInfoInterceptorEntryDTO[];
        disabled?: readonly string[];
        forced?: readonly string[];
        mutated?: readonly WorldInfoMutation[];
        notifyOnMatch?: readonly MatchRequest[];
        activationOverrides?: {
          disableRecursion?: true;
          sourceTokenBudget?: number;
        };
      } = {};
      if (notifyOnMatch.length) result.notifyOnMatch = notifyOnMatch;
      if (additionalEntries.length) result.additionalEntries = additionalEntries;
      if (outcome.disabled.length > 0) result.disabled = outcome.disabled;
      if (outcome.forced.length > 0) result.forced = outcome.forced;
      if (
        outcome.mutated.length > 0 ||
        selectionMutations.size > 0 ||
        runtimePlacements.size > 0 ||
        selectionEntries.length > 0
      ) {
        const mutations = new Map<string, WorldInfoMutation>();
        for (const mutation of outcome.mutated) {
          mutations.set(mutation.entryId, {
            id: mutation.entryId,
            content: mutation.content,
            ...(mutation.slotName || mutation.ownerData?.injectLore !== undefined ? { placement: {
              type: 'outlet_only',
              ...(mutation.slotName ? { slotName: mutation.slotName } : {}),
              ...(mutation.ownerData?.injectLore !== undefined ? { ownerData: mutation.ownerData } : {}),
            } as const } : {}),
          });
        }
        for (const [id, selectionContent] of selectionMutations) {
          mutations.set(id, {
            ...mutations.get(id),
            id,
            selectionContent,
          });
        }
        for (const [id, placement] of runtimePlacements) {
          if (mutations.get(id)?.placement?.type === 'outlet_only') continue;
          mutations.set(id, {
            ...mutations.get(id),
            id,
            placement,
          });
        }
        const rows = ownsPreset ? orderRisuLore(selectionEntries, 'source') : selectionEntries;
        for (const [sourceOrder, entry] of rows.entries()) {
          const current = mutations.get(entry.id);
          const projection = recovered.get(entry.id);
          const effective = projection ?? entry;
          const preventRecursion = (effective.prevent_recursion && !entry.prevent_recursion) ||
            (settings?.disableRecursion && effective.extensions['_risu_recursive'] !== true);
          const prior = effective.extensions['_risu_prior_probabilities'];
          const probabilities = effective.use_probability && Array.isArray(prior) && prior.length && prior.every(Number.isFinite)
            ? [...prior, effective.probability]
            : effective.use_probability && !entry.use_probability ? [effective.probability] : undefined;
          // An empty projection clears legacy primary keys that came from additional_keys.
          const scan = ownsPreset && !entry.constant && (projection !== undefined || entry.key.length > 0)
            ? risuScanOptions(entry, messageCount, defaultScanDepth, settings?.fullWordMatching ?? false, projection) : undefined;
          let placement = current?.placement;
          if (ownsPreset && !placement) {
            const side = entry.extensions['_risu_description_side'];
            if (entry.position === 0 && side === 'before') placement = descriptionPlacement('before');
            else if ((entry.position === 1 && side === 'after') ||
                (entry.position === 0 && !side && hasAfterDescriptionPosition(entry))) placement = descriptionPlacement('after');
            else if (entry.position === 0) placement = { type: 'preset_block', marker: 'world_info_before', side: 'before', shared: true };
            else if (entry.position === 4) {
              const direction = entry.extensions['_risu_depth_direction']
                ?? (entry.extensions['_risu_reverse_depth_note'] ? 'from_end' : 'from_start');
              if (direction === 'from_end' || entry.depth > 0) placement = {
                type: 'chat_depth',
                depth: Math.max(0, entry.depth),
                direction: direction === 'from_end' ? 'from_end' : 'from_start',
                role: entry.role === 'assistant' || entry.role === 'user' ? entry.role : 'system',
              };
              else if (entry.depth === 0) placement = postEverythingPlacement(entry.role);
            }
          }
          mutations.set(entry.id, {
            ...current,
            ...(placement ? { placement } : {}),
            id: entry.id,
            outputOrder: 'insertion',
            ...(ownsPreset ? { scan: {
              ...scan, sourceOrder,
              ...(preventRecursion ? { preventRecursion: true as const } : {}),
              ...(effective.exclude_recursion && !entry.exclude_recursion ? { excludeRecursion: true as const } : {}),
              ...(effective.priority !== entry.priority ? { priority: effective.priority } : {}),
              ...(probabilities ? { probabilities } : {}),
            } } : {}),
          });
        }
        // sendChat excludes injectors from ordinary lore but still honors an explicit second position.
        for (const { entryId, ownerData } of outcome.mutated) {
          if (ownerData?.injectAt === undefined) continue;
          const mutation = mutations.get(entryId)!;
          const target = mutation.placement;
          const placement = !target || (target.type === 'preset_block' && target.marker === 'world_info_before')
            ? { type: 'outlet_only' as const } : target;
          mutations.set(entryId, { ...mutation, placement: { ...placement, ownerData } });
        }
        result.mutated = [...mutations.values()];
      }
      if (activationOverrides) result.activationOverrides = activationOverrides;
      return result;
    }), 100);
    log.info('worldInfoInterceptor: registered');
  }

  return {
    registerAll(): void {
      registerMacroInterceptor();
      registerMessageContentProcessor();
      registerInterceptor();
      registerWorldInfoInterceptor();
      registerContextHandler();
    },
  };
}
