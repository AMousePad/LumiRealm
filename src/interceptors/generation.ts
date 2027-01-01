import type { LlmMessage } from '../adapters/spindle-extras.js';
import { stripSetvarSpans, hasSetvarFamily } from '../interpreter/evaluator/strip-setvar.js';
import {
  getDecoratorBuffers as readDecoratorBuffers,
  setDecoratorBuffers,
  clearDecoratorBuffers as clearDecoratorBuffer,
} from '../interpreter/decorator-buffers.js';
import { userIdAls } from '../interpreter/runtime/als.js';
import type { InjectAtPlan } from '../payload/lorebook-decorator-runtime.js';
import { buildBackendPipelineInput, listLivePromptRegexScripts } from './prompt-regex-apply.js';
import { formatRuleTimings } from '../core/regex/regex-core.js';
import { applyRisuChatRanges, unescapeRequest } from './risu-chat-ranges.js';
import { isOwnedVerbatimPreset } from '../core/preset/owned-metadata.js';
import type { CreateLumiInterceptorsDeps } from './deps.js';

type HostApi = import('lumiverse-spindle-types').SpindleAPI;
type InterceptHandler = import('lumiverse-spindle-types').InterceptorHandler;
declare const spindle: Omit<HostApi, 'registerInterceptor'> & {
  registerInterceptor(handler: (messages: Parameters<InterceptHandler>[0], context: Parameters<InterceptHandler>[1] & { frontendSessionId?: string; presetId?: string | null }, signal?: AbortSignal) => ReturnType<InterceptHandler>, priority: number, options: { required: boolean }): unknown;
};

// Past its time budget the host keeps the original messages, which silently
// ships an unmodified prompt. Stage marks explain such an overrun in the log.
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
export function registerInterceptor(deps: CreateLumiInterceptorsDeps): void {
  const { log, errMsg, activeCardByChat } = deps;

  // The host skips its own regex pass for every chat that LumiRealm owns.
  async function runPromptRegex(
    messages: LlmMessage[],
    chatId: string,
    characterId: string,
    userId: string,
    ctx: { readonly presetId?: string | null; readonly personaId?: string | null },
  ): Promise<LlmMessage[]> {
    if (!deps.isPromptRegexAuthoritative(chatId)) return messages;
    try {
      const start = Date.now();
      const scripts = await listLivePromptRegexScripts(characterId, chatId, userId, ctx.presetId);
      if (scripts.length === 0) return messages;
      const listed = Date.now();
      const prebuilt = await buildBackendPipelineInput(
        chatId,
        characterId,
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
      const built = Date.now();
      const result = await deps.dispatchPromptRegex(prebuilt, scripts, messages.slice(), userId);
      if (result.ruleMs) {
        const ruleMs = result.ruleMs;
        log.debug(
          `interceptor.promptRegex.timing chat=${chatId} list=${listed - start}ms prebuilt=${built - listed}ms ` +
            `runner=${Date.now() - built}ms regex=${ruleMs.reduce((sum, ms) => sum + ms, 0).toFixed(1)}ms ` +
            `top=[${formatRuleTimings(scripts.map((script, index) => [script.name ?? `#${index}`, ruleMs[index] ?? 0] as const))}]`,
        );
      }
      if (!result.ok || !result.changed) return messages;
      log.info(
        `interceptor.promptRegex: chat=${chatId} applied scripts=${scripts.length} messages=${result.messages.length} (via runner)`,
      );
      return result.messages;
    } catch (err) {
      log.error(
        `interceptor.promptRegex threw for prompt-regex-owned chat=${chatId} (host skipped its pass): ` +
          `${errMsg(err)}. Shipping an UN-REGEX'd prompt.`,
      );
      return messages;
    }
  }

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
      const ruled = await userIdAls.run(userId, () => runPromptRegex(messages, chatId, ctx.characterId ?? '', userId, ctx));
      const ranged = applyRisuChatRanges(ruled, ctx.presetMetadata);
      return isOwnedVerbatimPreset({ lumirealm: ctx.presetMetadata }) ? unescapeRequest(ranged) : ranged;
    }

    return userIdAls.run(userId, async () => {
      let out: LlmMessage[] = messages;
      const stage = createStageTimer();
      const dryRun = ctx.isDryRun === true || ('dryRun' in ctx && ctx.dryRun === true);
      const ownsPreset = isOwnedVerbatimPreset({ lumirealm: ctx.presetMetadata });

      try {
        if (!dryRun) await deps.runMessageVarPass(chatId, active.card.character_id, userId);
      } catch (err) {
        log.warn(`interceptor.runMessageVarPass threw chat=${chatId}: ${errMsg(err)}`);
      }
      stage.mark('messageVarPass');
      out = out.map((m) => {
        // Risu runs variable writes on chat.message, excluding the separate firstMessage and prompt blocks.
        if (ownsPreset && (!m.__isChatHistory || ('__isHistoryGreeting' in m && m.__isHistoryGreeting === true))) return m;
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

      out = await runPromptRegex(out, chatId, active.card.character_id, userId, ctx);
      stage.mark('promptRegex');
      // Risu slices its chat list after prompt regex and before editRequest triggers see the request.
      out = applyRisuChatRanges(out, ctx.presetMetadata);

      // An owned block already applied its selected inject_at entries before its macros ran.
      const buffers = dryRun || ownsPreset ? undefined : readDecoratorBuffers(chatId);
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
        const contents = await deps.resolveReadonlyMany(
          buffers.injectAt.map((plan) => plan.content),
          chatId,
          active.card.character_id,
          userId,
        );
        const applyResult = applyInjectAtToMessages(
          out,
          buffers.injectAt.map((plan, i) => ({ ...plan, content: contents[i]! })) as readonly InjectAtPlan[],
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
      out = unescapeRequest(out);

      const interceptorMs = stage.elapsed();
      if (interceptorMs >= SLOW_INTERCEPTOR_WARN_MS) {
        log.warn(`interceptor slow chat=${chatId} total=${interceptorMs}ms stages=[${stage.summary()}]`);
      }

      return out;
    });
  }, 100, { required: true });
  log.info('interceptor: registered (editInput + editRequest)');
}
