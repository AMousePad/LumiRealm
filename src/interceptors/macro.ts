import type { Message } from '../core/cbs/index.js';
import { runPipeline, type RunPipelineInput } from '../interpreter/evaluator/pipeline.js';
import type { VarReadRecorder } from '../interpreter/evaluator/context.js';
import { perfEnabled, perfRecord } from '../util/perf.js';
import {
  lookupMacroInterceptor,
  cacheMacroInterceptor,
  macroInterceptorCacheStats,
} from '../state/chat/macro-interceptor-cache.js';
import { collectLegacyGlobals, mergeEffectiveGlobals, readEffectiveGlobals } from '../state/variables/toggle-preferences.js';
import { recordPresetToggleValues, toggleDefinitionDefaults } from '../state/variables/preset-toggle-values.js';
import { pinnedToggleValues } from '../state/variables/local-toggles.js';
import { getActiveAssetIndexes } from '../interpreter/asset-cache.js';
import { getActiveLorebook } from '../state/lorebook/lorebook-cache.js';
import { readCachedLocalLore } from '../state/lorebook/local-lore.js';
import { lumiEntryToRisuLore } from '../state/lorebook/lorebook-fetch.js';
import { getScreenDims } from '../interpreter/screen-dims-cache.js';
import { getCachedMessages } from '../interpreter/messages-cache.js';
import { getActiveCharacterImage, getActivePersonaImage } from '../interpreter/image-cache.js';
import { getDecoratorBuffers as readDecoratorBuffers } from '../interpreter/decorator-buffers.js';
import { toRisuFirstMessageIndex } from '../interpreter/greeting-index.js';
import { risuRuleFields } from '../core/regex/regex-apply.js';
import { evaluateScriptText } from '../core/regex/regex-core.js';
import { hasOwnedPresetCapability, isOwnedVerbatimPreset, parseRisuDefaultVariables, readLumirealmPresetMeta, withPromptSwitches } from '../core/preset/owned-metadata.js';
import {
  evaluateOwnedPresetBlock,
  extractAuthorsNoteText,
  extractPositionPtFromActivatedEntries,
  extractRisuMessageFrame,
  mergeActivatedLore,
  orderRisuLore,
  type ActivatedWorldInfoEntryView,
  type PromptBlockSnapshotView,
} from '../interpreter/preset/runtime-evaluator.js';
import { loreAt } from '../core/preset/request-markers.js';
import { prepareRisuMessageFrame, renderRisuHistory } from '../interpreter/preset/risu-history.js';
import { withMaybeUser, type CreateLumiInterceptorsDeps } from './deps.js';

type HostApi = import('lumiverse-spindle-types').SpindleAPI;
type MacroHandler = Parameters<HostApi['registerMacroInterceptor']>[0];
type OwnedHistory = ReturnType<typeof renderRisuHistory> | ReturnType<typeof prepareRisuMessageFrame>;
declare const spindle: Omit<HostApi, 'registerMacroInterceptor'> & {
  registerMacroInterceptor(
    handler: (ctx: Parameters<MacroHandler>[0] & { sourceOwner?: { extensionIdentifier: string } }) =>
      ReturnType<MacroHandler> | Promise<string | void | { text: string; history: OwnedHistory; volatile: true }>,
    priority: number, options: { handlesOwnedSources: boolean }): void;
};

const PRESET_SOURCES = new Set(['prompt_source:preset_block', 'prompt_source:preset_setting', 'prompt_source:preset_history']);

// The host sends the turns of a preset run without their times.
function withMessageTimes(messages: readonly Message[], cached: readonly Message[] | null): readonly Message[] {
  if (cached?.length !== messages.length || messages.some((message, i) => message.role !== cached[i]!.role)) return messages;
  return messages.map((message, i) => message.createdAt ? message : { ...message, createdAt: cached[i]!.createdAt });
}

export function registerMacroInterceptor(deps: CreateLumiInterceptorsDeps): void {
  const { log, errMsg, activeCardByChat } = deps;
  let diagInterceptorCall = 0;
  let lastMicCacheStatsAt = 0;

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

  type ActiveRule = Awaited<ReturnType<typeof spindle.regex_scripts.getActive>>[number];
  let activeRules: { readonly key: string; readonly at: number; readonly rows: Promise<readonly ActiveRule[]> } | null = null;

  async function activeRuleWithFind(text: string, characterId: string, chatId: string, userId: string): Promise<ActiveRule | undefined> {
    const key = JSON.stringify([characterId, chatId, userId]);
    if (activeRules?.key !== key || Date.now() - activeRules.at > 1_000) {
      const reads = (['prompt', 'response', 'display'] as const).map(target =>
        spindle.regex_scripts.getActive({ target, characterId, chatId, userId }));
      activeRules = { key, at: Date.now(), rows: Promise.all(reads).then(rows => rows.flat()) };
    }
    let rows: readonly ActiveRule[];
    try {
      rows = await activeRules.rows;
    } catch (err) {
      activeRules = null;
      log.error(`macroInterceptor: active regex rules of chat=${chatId} could not be read, evaluating as rule output: ${errMsg(err)}`);
      return undefined;
    }
    // A replacement made only of macros can equal another rule's find pattern.
    if (rows.some(row => row.replace_string === text)) return undefined;
    return rows.find(row => row.find_regex === text && row.substitute_macros !== 'none');
  }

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
    // The host sends owned regex rules without a source hint, and Risu evaluates rule output in several passes.
    const promptBlock = (ctx.env as { promptBlock?: PromptBlockSnapshotView }).promptBlock;
    const ownedPresetSource = ownedSource && (promptBlock !== undefined || PRESET_SOURCES.has(sourceHint ?? ''));
    const ownedRegexRule = ownedSource && sourceHint === undefined && !ownedPresetSource;
    const envExtra = (ctx.env as { extra?: Record<string, unknown> }).extra;
    const presetMeta = withPromptSwitches(readLumirealmPresetMeta(envExtra?.['presetMetadata']), envExtra?.['promptVariables']);
    if (ownedPresetSource && presetMeta?.mode === 'owned-verbatim' && !hasOwnedPresetCapability(spindle.host)) {
      throw new TypeError('Update Lumiverse to use this RisuAI preset.');
    }
    log.trace(
      `macroInterceptor.enter #${callId} chat=${chatId ?? '<none>'} active_present=${activeBefore} ` +
        `commit=${ctx.commit} phase=${ctx.phase} sourceHint=${sourceHint ?? '<none>'} userId=${ctx.userId ?? '<none>'} ` +
        `tmpl_len=${ctx.template.length} has_marker=${hasMarker} ` +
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
    const envCharacterId = typeof envExtra?.['characterId'] === 'string' ? envExtra['characterId'] : null;
    const preparesFrame = ownedPresetSource && sourceHint === 'prompt_source:preset_history' && envExtra?.['presetHistoryFrame'] === true;
    let cached = chatId ? activeCardByChat.get(chatId) : undefined;
    // A world book change can evict the card between the history frame and any later preset block.
    if (!cached && ownedPresetSource && chatId && ctx.userId && (preparesFrame || envExtra?.['preserveMessageSource'] !== false)) {
      cached = await deps.ensureActiveCardForChat(chatId, envCharacterId, ctx.userId) ?? undefined;
    }
    if (!cached && !ownedSource) {
      log.warn(
        `macroInterceptor.exit #${callId} path=no_active_card chat=${chatId} ` +
          `elapsed=${Date.now() - t0}ms ⚠ falling back to Lumi native eval. ` +
          `activeCardByChat keys=[${[...activeCardByChat.keys()].map((k) => k.slice(0, 8)).join(',')}]`,
      );
      return;
    }
    const ownerMismatch = cached !== undefined && !!ctx.userId && cached.ownerUserId !== ctx.userId;
    if (ownerMismatch && !ownedSource) {
      log.warn(
        `macroInterceptor.exit #${callId} path=owner_mismatch chat=${chatId} ` +
          `cached=${cached!.ownerUserId} ctx=${ctx.userId} elapsed=${Date.now() - t0}ms`,
      );
      return;
    }
    // A preset and its rules also run for cards that RisuAI never made.
    const active = ownerMismatch ? undefined : cached;
    const evalChatId = chatId ?? (envCharacterId ? `preview:${envCharacterId}` : 'owned-preset');
    const ownerUserId = ctx.userId ?? active?.ownerUserId ?? '';
    const promptVariables = envExtra?.['promptVariables'];
    const snapshot = recordPresetToggleValues(
      evalChatId, ownerUserId, envExtra?.['presetId'], promptVariables, envExtra?.['promptVariableDefaults'],
      chatId !== null && ctx.commit !== false,
    );
    const legacyGlobals = collectLegacyGlobals({
      global: ctx.env.variables.global,
      local: ctx.env.variables.local,
      promptVariables,
    });
    const ownedRun = ownedPresetSource || (ownedSource && (isOwnedVerbatimPreset(envExtra?.['presetMetadata'])
      || (!active && sourceHint?.startsWith('regex_script:') === true && typeof envExtra?.['presetId'] === 'string')));
    // A standalone rule request can supply explicit values without a defaults table.
    const presetOverrides = ownedRun && !envExtra?.['promptVariableDefaults'] && promptVariables
      ? snapshot?.values : snapshot?.overrides;
    const defaultToggles = { ...toggleDefinitionDefaults(evalChatId, ownerUserId), ...snapshot?.values };
    const overridingToggles = { ...presetOverrides, ...pinnedToggleValues(evalChatId, ownerUserId) };
    const effectiveGlobals = ownerUserId
      ? await readEffectiveGlobals(ownerUserId, legacyGlobals, defaultToggles, overridingToggles)
      : mergeEffectiveGlobals(legacyGlobals, null, defaultToggles, overridingToggles);
    const selectedLore = Array.isArray(envExtra?.['activatedWorldInfoEntries'])
      ? envExtra['activatedWorldInfoEntries'] as readonly ActivatedWorldInfoEntryView[] : null;
    const activatedEntries = ownedPresetSource && selectedLore ? mergeActivatedLore(selectedLore) : selectedLore;
    const positionPt = ownedPresetSource || (selectedLore && isOwnedVerbatimPreset(envExtra?.['presetMetadata']))
      ? extractPositionPtFromActivatedEntries(activatedEntries ?? [])
      : readDecoratorBuffers(evalChatId)?.positionPt;
    const cardFields = active?.card.prompt_fields;
    const storedNote = extractAuthorsNoteText(envExtra?.['authorsNote']);
    // An ordinary preset only sees the depth prompt of a card as this seeded note. Here it has its own place.
    const authorsNote = ownedPresetSource && storedNote === cardFields?.depthPrompt?.prompt ? '' : storedNote;
    const presetDefaults = parseRisuDefaultVariables(presetMeta?.defaultVariables);

    const micDynForKey = (ctx.env as { dynamicMacros?: Record<string, string> }).dynamicMacros;
    const micCtxKey = `${micDynForKey?.chat_index ?? ''}|${micDynForKey?.role ?? ''}|${ownedSource}|${ownedRegexRule}|${JSON.stringify([effectiveGlobals, positionPt ?? null, authorsNote, presetDefaults])}`;
    const hit = ownedRun ? null : lookupMacroInterceptor(evalChatId, ctx.template, ctx.commit !== false, micCtxKey);
    if (hit !== null) {
      maybeEmitMicCacheStats();
      log.trace(
        `macroInterceptor.exit #${callId} path=cache_hit elapsed=${Date.now() - t0}ms ` +
          `tmpl_len=${ctx.template.length} out_len=${hit.result.length}`,
      );
      return { text: hit.result, touchedVars: hit.touchedVars, volatile: hit.volatile };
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

    const assetIndexes = getActiveAssetIndexes(evalChatId);
    const scriptstateDefaults = active?.card.risuPayload.scriptstate_defaults;
    const screenDims = getScreenDims(ctx.userId);
    const charImage = getActiveCharacterImage(evalChatId);
    const personaImage = getActivePersonaImage(ctx.userId);

    const dynamicMacros = (ctx.env as { dynamicMacros?: Record<string, string> }).dynamicMacros;
    const dynChatIndex = dynamicMacros?.chat_index;
    const dynChatIndexNum = typeof dynChatIndex === 'string' && /^-?\d+$/.test(dynChatIndex)
      ? parseInt(dynChatIndex, 10) - 1
      : undefined;
    const dynRole = typeof dynamicMacros?.role === 'string' ? dynamicMacros.role : undefined;
    const frame = Array.isArray(envExtra?.['messages']) ? extractRisuMessageFrame(envExtra['messages']) : null;
    const messages = ownedPresetSource
      ? frame ? withMessageTimes(frame.messages, getCachedMessages(evalChatId)) : getCachedMessages(evalChatId)
      : getCachedMessages(evalChatId) ?? frame?.messages;
    const activeLore = active && chatId
      ? getActiveLorebook(chatId, (await readCachedLocalLore(spindle, chatId, ownerUserId)).map(lumiEntryToRisuLore))
      // A card that Risu never made has no stored Risu lore, so its active entries stand in.
      : ownedPresetSource ? orderRisuLore(activatedEntries ?? [], 'source').map(lumiEntryToRisuLore) : [];
    if (ctx.template.includes('lorebook') || ctx.template.includes('{{#each')) {
      log.trace(`macroInterceptor #${callId}: lorebook entries=${activeLore.length} for chat=${chatId} (tmpl mentions lorebook/each)`);
    }

    const firstMessage = charCard.firstMessage || frame?.greetingContent || '';
    const modulesByNamespace = active ? deps.modulesByNamespaceFromCard(active.card) : null;
    const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
    const characterId = active?.card.character_id ?? envCharacterId;
    const shared = {
      chatId: evalChatId,
      ...(ctx.userId !== undefined ? { userId: ctx.userId } : {}),
      ...(characterId ? { characterId } : {}),
      userName: namesEnv.user ?? '',
      charName: namesEnv.char ?? charCard.name ?? '',
      ...(cardFields?.nickname ? { nickname: cardFields.nickname } : {}),
      ...(personaImage ? { personaImage } : {}),
      character: {
        description: charCard.description ?? '',
        personality: charCard.personality ?? '',
        scenario: charCard.scenario ?? '',
        exampleDialogue: charCard.mesExamples ?? charCard.mesExamplesRaw ?? '',
        mainPrompt: charCard.systemPrompt ?? '',
        postHistoryInstructions: charCard.postHistoryInstructions ?? '',
        creatorNotes: charCard.creatorNotes ?? '',
        ...(authorsNote ? { authorsNote } : {}),
        firstMessage,
        alternateGreetings: charCard.alternateGreetings ?? [],
        selectedAlternateGreetingIndex: toRisuFirstMessageIndex(envChat.greetingIndex ?? frame?.greetingIndex),
        selectedGreeting: firstMessage,
        ...(assetIndexes?.assets ? { additionalAssets: assetIndexes.assets } : {}),
        ...(assetIndexes?.emotions ? { emotionImages: assetIndexes.emotions } : {}),
        ...(charImage ? { image: charImage } : {}),
      },
      chat: {
        ...(typeof envChat.messageCount === 'number' ? { messageCount: envChat.messageCount } : {}),
        ...(typeof envChat.lastMessage === 'string' ? { lastMessage: envChat.lastMessage } : {}),
        ...(typeof envChat.lastUserMessage === 'string' ? { lastUserMessage: envChat.lastUserMessage } : {}),
        ...(typeof envChat.lastCharMessage === 'string' ? { lastCharMessage: envChat.lastCharMessage } : {}),
        ...(typeof envChat.lastMessageId === 'number' ? { lastMessageId: envChat.lastMessageId } : {}),
        ...(messages ? { messages } : {}),
      },
      variables: {
        local: ctx.env.variables.local,
        global: effectiveGlobals,
        chat: ctx.env.variables.chat,
      },
      system: {
        ...(typeof envSystem.model === 'string' ? { model: envSystem.model } : {}),
        ...(typeof envSystem.maxContext === 'number' ? { maxContext: envSystem.maxContext } : {}),
      },
      ...(scriptstateDefaults && Object.keys(scriptstateDefaults).length > 0 ? { scriptstateDefaults } : {}),
      ...(screenDims ? { screenWidth: screenDims.width, screenHeight: screenDims.height } : {}),
      legacyMediaFindings: deps.getCachedSettingsSync(ctx.userId).legacyMediaFindings,
      lorebook: activeLore,
      ...(modulesByNamespace ? { modulesByNamespace } : {}),
    } satisfies Partial<RunPipelineInput>;

    if (ownedPresetSource) {
      const loreId = envExtra?.['worldInfoEntryId'];
      const lore = typeof loreId === 'string' ? activatedEntries?.find((entry) => entry.id === loreId) : undefined;
      if (loreId !== undefined && !lore) {
        throw new TypeError('Owned preset requested an entry outside the activated World Info snapshot');
      }
      const memory = envExtra?.['memory'] as { enabled?: boolean; formatted?: string } | undefined;
      const blockMeta = promptBlock?.id ? presetMeta?.blockMeta?.[promptBlock.id] : undefined;
      const input = {
        ...shared,
        ...(lore ? { worldInfoContent: lore.content } : {}),
        template: ctx.template,
        ...(promptBlock ? { promptBlock } : {}),
        ...(blockMeta ? { blockMeta } : {}),
        presetMeta,
        card: { ...cardFields, utilityBot: active?.card.risuPayload.utility_bot === true },
        personaText: charCard.persona ?? '',
        authorsNote,
        ...(memory?.enabled && typeof memory.formatted === 'string' ? { memoryContent: memory.formatted } : {}),
        ...(activatedEntries ? { activatedEntries } : {}),
        positionPt: positionPt ?? {},
        recorder,
      };
      if (sourceHint === 'prompt_source:preset_history') {
        const history = (preparesFrame ? prepareRisuMessageFrame : renderRisuHistory)(input, envExtra?.['presetHistoryTurns']);
        return { text: '', history, volatile: true };
      }
      const [direction, depth] = lore?.ownerData?.['chatDepth']?.split(':') ?? [];
      const place = lore && direction
        ? loreAt({ order: orderRisuLore(activatedEntries!).reverse().indexOf(lore), fromEnd: direction === 'from_end', depth: Number(depth) }) : '';
      const text = place + evaluateOwnedPresetBlock(input);
      log.trace(
        `macroInterceptor.exit #${callId} path=owned_preset elapsed=${Date.now() - t0}ms ` +
          `block=${promptBlock?.id ?? '<none>'} in_len=${ctx.template.length} out_len=${text.length}`,
      );
      return text;
    }

    let resolved: string;
    const __ppT0 = perfEnabled() ? Date.now() : 0;
    try {
      const evaluate = (template: string): string => runPipeline({
        ...shared,
        template,
        reparseMacroResults: !ownedSource,
        phase: ctx.commit ? 'commit' : 'display',
        ...(dynChatIndexNum !== undefined ? { currentMessageIndexOverride: dynChatIndexNum } : {}),
        ...(dynRole !== undefined ? { currentMessageRoleOverride: dynRole } : {}),
        ...(charCard.persona ? { personaText: charCard.persona } : {}),
        ...(Object.keys(presetDefaults).length > 0 ? { presetDefaultVariables: presetDefaults } : {}),
        ...(positionPt ? { positionPt } : {}),
      }, { recorder });
      // The host sends find patterns the same way as rule output. Risu evaluates those once, and only with the cbs flag.
      const findOf = ownedRegexRule && active && chatId
        ? await activeRuleWithFind(ctx.template, active.card.character_id, chatId, ownerUserId) : undefined;
      if (findOf && risuRuleFields(findOf).risuActions?.includes('cbs') === false) resolved = ctx.template;
      else resolved = ownedRegexRule && !findOf ? evaluateScriptText(ctx.template, evaluate) : evaluate(ctx.template);
    } catch (err) {
      if (ownedSource) throw err;
      log.warn(`macroInterceptor: runPipeline threw chat=${evalChatId} phase=${ctx.phase}: ${errMsg(err)}. Passing through.`);
      return;
    }
    if (__ppT0) perfRecord("cbs.runPipeline", Date.now() - __ppT0);

    const resolvedMarker = /★[A-Z_]+★|###[A-Z_]+###/.exec(resolved)?.[0] ?? null;
    const stillHasRaw = resolved.includes('{{');

    const touchedVars = [...recorder.touched];
    if (!ownedRun) {
      cacheMacroInterceptor(evalChatId, ctx.template, ctx.commit !== false, micCtxKey, resolved, touchedVars, recorder.volatile);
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
