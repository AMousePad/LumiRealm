import { runPipeline } from '../interpreter/evaluator/pipeline.js';
import type { VarReadRecorder } from '../interpreter/evaluator/context.js';
import { perfEnabled, perfRecord } from '../util/perf.js';
import {
  lookupMacroInterceptor,
  cacheMacroInterceptor,
  macroInterceptorCacheStats,
} from '../state/chat/macro-interceptor-cache.js';
import { collectLegacyGlobals, readEffectiveGlobals } from '../state/variables/toggle-preferences.js';
import { baseToggleValues, recordPresetToggleValues } from '../state/variables/preset-toggle-values.js';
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
import { withMaybeUser, type CreateLumiInterceptorsDeps } from './deps.js';

type HostApi = import('lumiverse-spindle-types').SpindleAPI;
type MacroHandler = Parameters<HostApi['registerMacroInterceptor']>[0];
declare const spindle: Omit<HostApi, 'registerMacroInterceptor'> & {
  registerMacroInterceptor(handler: (ctx: Parameters<MacroHandler>[0] & { sourceOwner?: { extensionIdentifier: string } }) => ReturnType<MacroHandler>, priority: number, options: { handlesOwnedSources: boolean }): void;
};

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
    // One host pass evaluates many rules, so its lookups share a read.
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
    const ownedRegexRule = ownedSource && sourceHint === undefined;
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

    if (!chatId) {
      log.trace(`macroInterceptor.exit #${callId} path=no_chat_id elapsed=${Date.now() - t0}ms`);
      return;
    }
    const active = activeCardByChat.get(chatId);
    if (!active) {
      log.warn(
        `macroInterceptor.exit #${callId} path=no_active_card chat=${chatId} ` +
          `elapsed=${Date.now() - t0}ms ⚠ falling back to Lumi native eval. ` +
          `activeCardByChat keys=[${[...activeCardByChat.keys()].map((k) => k.slice(0, 8)).join(',')}]`,
      );
      return;
    }
    if (ctx.userId && active.ownerUserId !== ctx.userId) {
      log.warn(
        `macroInterceptor.exit #${callId} path=owner_mismatch chat=${chatId} ` +
          `cached=${active.ownerUserId} ctx=${ctx.userId} elapsed=${Date.now() - t0}ms`,
      );
      return;
    }

    const ownerUserId = ctx.userId ?? active.ownerUserId;
    const envExtra = (ctx.env as { extra?: { presetId?: unknown; promptVariables?: unknown } }).extra;
    recordPresetToggleValues(chatId, ownerUserId, envExtra?.presetId, envExtra?.promptVariables);
    const legacyGlobals = collectLegacyGlobals({
      global: ctx.env.variables.global,
      local: ctx.env.variables.local,
      promptVariables: envExtra?.promptVariables,
    });
    const effectiveGlobals = await readEffectiveGlobals(
      ownerUserId,
      legacyGlobals,
      baseToggleValues(chatId, ownerUserId),
      pinnedToggleValues(chatId, ownerUserId),
    );

    const micDynForKey = (ctx.env as { dynamicMacros?: Record<string, string> }).dynamicMacros;
    const micCtxKey = `${micDynForKey?.chat_index ?? ''}|${micDynForKey?.role ?? ''}|${ownedSource}|${ownedRegexRule}|${JSON.stringify(effectiveGlobals)}`;
    const hit = lookupMacroInterceptor(chatId, ctx.template, ctx.commit !== false, micCtxKey);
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

    const assetIndexes = getActiveAssetIndexes(chatId);
    const scriptstateDefaults = active.card.risuPayload.scriptstate_defaults;
    const screenDims = getScreenDims(ctx.userId);
    const charImage = getActiveCharacterImage(chatId);
    const personaImage = getActivePersonaImage(ctx.userId);

    const dynamicMacros = (ctx.env as { dynamicMacros?: Record<string, string> }).dynamicMacros;
    const dynChatIndex = dynamicMacros?.chat_index;
    const dynChatIndexNum = typeof dynChatIndex === 'string' && /^-?\d+$/.test(dynChatIndex)
      ? parseInt(dynChatIndex, 10) - 1
      : undefined;
    const dynRole = typeof dynamicMacros?.role === 'string' ? dynamicMacros.role : undefined;
    const cachedMessages = getCachedMessages(chatId);
    const activeLore = getActiveLorebook(chatId, (await readCachedLocalLore(spindle, chatId, ownerUserId)).map(lumiEntryToRisuLore));
    if (ctx.template.includes('lorebook') || ctx.template.includes('{{#each')) {
      log.trace(`macroInterceptor #${callId}: lorebook entries=${activeLore.length} for chat=${chatId} (tmpl mentions lorebook/each)`);
    }

    let resolved: string;
    const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
    const __ppT0 = perfEnabled() ? Date.now() : 0;
    try {
      const evaluate = (template: string): string => runPipeline({
        template,
        reparseMacroResults: !ownedSource,
        phase: ctx.commit ? 'commit' : 'display',
        chatId,
        ...(ctx.userId !== undefined ? { userId: ctx.userId } : {}),
        ...(dynChatIndexNum !== undefined ? { currentMessageIndexOverride: dynChatIndexNum } : {}),
        ...(dynRole !== undefined ? { currentMessageRoleOverride: dynRole } : {}),
        characterId: active.card.character_id,
        userName: namesEnv.user ?? '',
        charName: namesEnv.char ?? charCard.name ?? '',
        ...(charCard.persona ? { personaText: charCard.persona } : {}),
        ...(personaImage ? { personaImage } : {}),
        character: {
          description: charCard.description ?? '',
          personality: charCard.personality ?? '',
          scenario: charCard.scenario ?? '',
          exampleDialogue: charCard.mesExamples ?? charCard.mesExamplesRaw ?? '',
          mainPrompt: charCard.systemPrompt ?? '',
          postHistoryInstructions: charCard.postHistoryInstructions ?? '',
          creatorNotes: charCard.creatorNotes ?? '',
          firstMessage: charCard.firstMessage ?? '',
          alternateGreetings: charCard.alternateGreetings ?? [],
          selectedAlternateGreetingIndex: toRisuFirstMessageIndex(
            envChat.greetingIndex,
          ),
          selectedGreeting: charCard.firstMessage ?? '',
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
          ...(cachedMessages ? { messages: cachedMessages } : {}),
        },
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
        ...(screenDims ? { screenWidth: screenDims.width, screenHeight: screenDims.height } : {}),
        legacyMediaFindings: deps.getCachedSettingsSync(ctx.userId).legacyMediaFindings,
        lorebook: activeLore,
        ...(deps.modulesByNamespaceFromCard(active.card) ? { modulesByNamespace: deps.modulesByNamespaceFromCard(active.card)! } : {}),
        ...(readDecoratorBuffers(chatId)?.positionPt
          ? { positionPt: readDecoratorBuffers(chatId)!.positionPt }
          : {}),
      }, { recorder });
      // The host sends find patterns the same way as rule output. Risu evaluates those once, and only with the cbs flag.
      const findOf = ownedRegexRule ? await activeRuleWithFind(ctx.template, active.card.character_id, chatId, ownerUserId) : undefined;
      if (findOf && risuRuleFields(findOf).risuActions?.includes('cbs') === false) resolved = ctx.template;
      else resolved = ownedRegexRule && !findOf ? evaluateScriptText(ctx.template, evaluate) : evaluate(ctx.template);
    } catch (err) {
      log.warn(`macroInterceptor: runPipeline threw chat=${chatId} phase=${ctx.phase}: ${errMsg(err)}. Passing through.`);
      return;
    }
    if (__ppT0) perfRecord("cbs.runPipeline", Date.now() - __ppT0);

    const resolvedMarker = /★[A-Z_]+★|###[A-Z_]+###/.exec(resolved)?.[0] ?? null;
    const stillHasRaw = resolved.includes('{{');

    const touchedVars = [...recorder.touched];
    if (resolved === ctx.template) {
      cacheMacroInterceptor(chatId, ctx.template, ctx.commit !== false, micCtxKey, resolved, touchedVars, recorder.volatile);
      maybeEmitMicCacheStats();
      log.trace(
        `macroInterceptor.exit #${callId} path=unchanged_passthrough elapsed=${Date.now() - t0}ms ` +
          `tmpl_len=${ctx.template.length} marker=${resolvedMarker ?? 'none'}`,
      );
      return { text: resolved, touchedVars, volatile: recorder.volatile };
    }
    cacheMacroInterceptor(chatId, ctx.template, ctx.commit !== false, micCtxKey, resolved, touchedVars, recorder.volatile);
    maybeEmitMicCacheStats();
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
