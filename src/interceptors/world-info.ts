import type { ActiveCard } from '../interpreter/dispatch.js';
import { runChatMetadataExclusive } from '../state/chat/chat-metadata-queue.js';
import { expectChatChange } from '../state/chat/own-chat-change.js';
import { invalidateRecentFlush } from '../state/chat/recent-flush-cache.js';
import { readLocalLore } from '../interpreter/runtime/local-lore.js';
import { loreBookSchema } from '../core/schemas/lorebook.js';
import { pickHashRand } from '../risu-compat/risu-helpers.js';
import { mapLoreBookEntry } from '../core/mappers/lorebook.js';
import {
  setDecoratorBuffers,
  clearDecoratorBuffers as clearDecoratorBuffer,
} from '../interpreter/decorator-buffers.js';
import { buildRisuWorldInfoOverrides } from '../payload/risu-world-info-depth-placement.js';
import { withMaybeUser, type CreateLumiInterceptorsDeps } from './deps.js';
import { interceptOwnedWorldInfo, type OwnedWorldInfoCtx, type OwnedWorldInfoResult } from './owned-world-info.js';

type HostApi = import('lumiverse-spindle-types').SpindleAPI;
declare const spindle: Omit<HostApi, 'registerWorldInfoInterceptor'> & {
  registerWorldInfoInterceptor(handler: (ctx: import('lumiverse-spindle-types').WorldInfoInterceptorCtxDTO) => Promise<(import('lumiverse-spindle-types').WorldInfoInterceptorResultDTO & { additionalEntries?: readonly import('lumiverse-spindle-types').WorldInfoInterceptorEntryDTO[] }) | OwnedWorldInfoResult | void>, priority: number): void;
};

function cardDisablesRecursiveWorldInfo(active: ActiveCard): boolean {
  const source = active.lumirealm.source?.card;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
  const root = source as Record<string, unknown>;
  const data =
    root['data'] && typeof root['data'] === 'object' && !Array.isArray(root['data'])
      ? root['data'] as Record<string, unknown>
      : root;
  const characterBook = data['character_book'];
  if (!characterBook || typeof characterBook !== 'object' || Array.isArray(characterBook)) {
    return false;
  }
  return (characterBook as Record<string, unknown>)['recursive_scanning'] === false;
}

async function persistSticky(
  { log }: CreateLumiInterceptorsDeps, chatId: string, userId: string, names: readonly string[], value: '1' | 'true',
): Promise<void> {
  await runChatMetadataExclusive(chatId, async () => {
    const chat = await spindle.chats.get(chatId, userId);
    const metadata = (chat?.metadata ?? {}) as Record<string, unknown>;
    const stored = metadata['chat_variables'];
    const variables: Record<string, unknown> = stored && typeof stored === 'object' ? { ...stored } : {};
    const changed = names.filter((name) => variables[name] !== value);
    if (changed.length === 0) return;
    for (const name of changed) variables[name] = value;
    expectChatChange(chatId);
    await spindle.chats.update(chatId, { metadata: { ...metadata, chat_variables: variables } as never }, userId);
    invalidateRecentFlush(chatId);
    log.info(`[decorators] sticky_writes chat=${chatId} count=${changed.length}/${names.length} keys=[${changed.slice(0, 3).join(',')}]`);
  });
}

export function registerWorldInfoInterceptor(deps: CreateLumiInterceptorsDeps): void {
  const { log, errMsg, activeCardByChat } = deps;

  log.info(`[decorators] registerWorldInfoInterceptor wired at boot`);
  spindle.registerWorldInfoInterceptor((ctx) => withMaybeUser(ctx.userId, async () => {
    const readOnly = ctx.purpose === 'query' || ('dryRun' in ctx && ctx.dryRun === true);
    const { ownsPreset, matchedTags } = ctx as OwnedWorldInfoCtx;
    if (ownsPreset && matchedTags) {
      if (readOnly) return;
      if (!ctx.userId || !matchedTags.every((tag) => /^__internal_(ka|da)_/.test(tag))) {
        throw new Error('Invalid world info activation receipt');
      }
      await persistSticky(deps, ctx.chatId, ctx.userId, matchedTags, 'true');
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
    if (ownsPreset) {
      return interceptOwnedWorldInfo(deps, ctx as OwnedWorldInfoCtx, active, additionalEntries, readOnly,
        (names) => persistSticky(deps, ctx.chatId, ctx.userId!, names, '1'));
    }
    const hasDecoratorEntries = ctx.entries.some((e) => {
      const stash = e.extensions?.['_risu_decorators'];
      return Array.isArray(stash) && stash.length > 0;
    });
    const selectionEntries = ctx.entries.filter(
      (e) => typeof e.extensions?.['_risu_source_hash'] === 'string',
    );
    if (!hasDecoratorEntries && selectionEntries.length === 0 && !active) {
      log.trace(`[decorators] worldInfoInterceptor skip chat=${ctx.chatId}: not a Risu chat, no stamped entries`);
      return;
    }
    const activationOverrides = active && cardDisablesRecursiveWorldInfo(active)
      ? { disableRecursion: true as const }
      : undefined;
    const runtimePlacements = active
      ? buildRisuWorldInfoOverrides(active, ctx.entries, readLocalLore(ctx.chatMetadata)).placements
      : new Map();
    log.info(
      `[decorators] worldInfoInterceptor ENTER chat=${ctx.chatId} entries=${ctx.entries.length}`,
    );
    const verbose = (() => {
      try {
        const env = (globalThis as { Bun?: { env?: Record<string, string | undefined> } }).Bun?.env;
        return env?.RISU_COMPAT_VERBOSE === '1';
      } catch { return false; }
    })();
    const { runWorldInfoInterceptor } = await import('../payload/lorebook-decorator-runtime.js');
    const verboseFn = verbose ? (m: string) => log.info(`[decorators] ${m}`) : undefined;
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
    const outcome = runWorldInfoInterceptor(
      {
        entries: ctx.entries.map((e) => ({
          id: e.id,
          disabled: e.disabled,
          constant: e.constant,
          scan_depth: e.scan_depth,
          comment: typeof e.comment === 'string' ? e.comment : '',
          key: Array.isArray(e.key) ? e.key : [],
          keysecondary: Array.isArray(e.keysecondary) ? e.keysecondary : [],
          content: typeof e.content === 'string' ? e.content : '',
          priority: typeof e.priority === 'number' ? e.priority : 0,
          order_value: e.order_value,
          selective: e.selective,
          selective_logic: e.selective_logic,
          use_regex: e.use_regex,
          case_sensitive: e.case_sensitive,
          match_whole_words: e.match_whole_words,
          probability: e.probability,
          use_probability: e.use_probability,
          prevent_recursion: e.prevent_recursion,
          exclude_recursion: e.exclude_recursion,
          extensions: e.extensions,
        })),
        messages: ctx.messages.map((m) => ({
          role: m.role,
          content: m.content,
          is_user: m.is_user,
          is_greeting: m.is_greeting,
          ...(m.greeting_index !== undefined ? { greeting_index: m.greeting_index } : {}),
        })),
        chatTurn: ctx.chatTurn,
        chatMetadata: ctx.chatMetadata,
        defaultScanDepth: ctx.activationSettings.globalScanDepth,
        maxRecursionPasses: activationOverrides?.disableRecursion ? 0 : ctx.activationSettings.maxRecursionPasses,
      },
      verboseFn,
    );
    const outcomeContentById = new Map(
      outcome.mutated.map((mutation) => [mutation.entryId, mutation.content]),
    );
    const selectionMutations = new Map<string, string>();
    if (active && ctx.userId && selectionEntries.length > 0) {
      const sourceContents = selectionEntries.map(
        (entry) => outcomeContentById.get(entry.id) ?? entry.content,
      );
      const resolvedContents = await deps.resolveReadonlyMany(
        sourceContents,
        ctx.chatId,
        active.card.character_id,
        ctx.userId,
        { cbsContext: true },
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
      log.info(
        `[decorators] worldInfoInterceptor chat=${ctx.chatId} ` +
          `entries_in=${ctx.entries.length} ` +
          `dec_carriers=stashed:${stashedDecCount}+inline:${inlineDecCount} ` +
          `outcome: disabled=${outcome.disabled.length} forced=${outcome.forced.length} ` +
          `mutated=${outcome.mutated.length} stickyWrites=${outcome.stickyWrites.length} ` +
          `positionPt=[${ptNames}] injectAt=[${injAtLocs}]`,
      );
    }

    const userId = ctx.userId;
    if (!readOnly && outcome.stickyWrites.length > 0 && userId) {
      try {
        await persistSticky(deps, ctx.chatId, userId, outcome.stickyWrites.map((write) => write.varName), '1');
      } catch (err) {
        log.warn(`[decorators] sticky_writes failed chat=${ctx.chatId}: ${errMsg(err)}`);
      }
    }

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
      mutated?: readonly {
        id: string;
        content?: string;
        selectionContent?: string;
        placement?: import('lumiverse-spindle-types').WorldInfoInterceptorPlacementDTO;
        outputOrder?: 'insertion';
      }[];
      activationOverrides?: {
        disableRecursion?: true;
      };
    } = {};
    if (additionalEntries.length) result.additionalEntries = additionalEntries;
    if (outcome.disabled.length > 0) result.disabled = outcome.disabled;
    if (outcome.forced.length > 0) result.forced = outcome.forced;
    if (
      outcome.mutated.length > 0 ||
      selectionMutations.size > 0 ||
      runtimePlacements.size > 0 ||
      selectionEntries.length > 0
    ) {
      const mutations = new Map<string, {
        id: string;
        content?: string;
        selectionContent?: string;
        placement?: import('lumiverse-spindle-types').WorldInfoInterceptorPlacementDTO;
        outputOrder?: 'insertion';
      }>();
      for (const mutation of outcome.mutated) {
        mutations.set(mutation.entryId, {
          id: mutation.entryId,
          content: mutation.content,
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
        mutations.set(id, {
          ...mutations.get(id),
          id,
          placement,
        });
      }
      for (const entry of selectionEntries) {
        mutations.set(entry.id, {
          ...mutations.get(entry.id),
          id: entry.id,
          outputOrder: 'insertion',
        });
      }
      result.mutated = [...mutations.values()];
    }
    if (activationOverrides) result.activationOverrides = activationOverrides;
    return result;
  }), 100);
  log.info('worldInfoInterceptor: registered');
}
