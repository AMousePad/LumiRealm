import type { HostApi, HostMessage } from './host.js';
import type { TriggerRuntimePreloaded } from './runtime/types.js';
import {
  sortLorebookEntriesBySourceOrder,
  type LorebookCache,
} from './runtime/lorebook.js';
import { loadGlobalVars, loadVars } from './runtime/chat-state.js';
import { makeSafeLogger } from '../log/safe-log.js';

const log = makeSafeLogger('listenEdit.preload');

interface CachedSnapshot {
  readonly snapshot: TriggerRuntimePreloaded;
  readonly ts: number;
  readonly characterId: string | null;
  readonly userId: string | undefined;
}

// Long enough for the render burst when a chat opens. Longer would serve stale data to a message sent right
// after.
const CACHE_TTL_MS = 150;
const cache = new Map<string, CachedSnapshot>();

export function invalidateListenEditPreload(chatId: string): void {
  if (cache.delete(chatId)) {
    log.debug(`invalidate chat=${chatId}`);
  }
}

export function resetListenEditPreloadCache(): void {
  cache.clear();
}

export async function preloadForListenEditChain(
  api: HostApi,
  chatId: string | undefined,
  characterId: string | null | undefined,
): Promise<TriggerRuntimePreloaded> {
  if (chatId) {
    const cached = cache.get(chatId);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS && cached.characterId === (characterId ?? null) && cached.userId === api.userId) {
      log.trace(`cache.hit chat=${chatId} age=${Date.now() - cached.ts}ms ` +
          `entries=${cached.snapshot.lorebook?.entries.length ?? 0} msgs=${cached.snapshot.messagesRaw?.length ?? 0}`,
      );
      return { ...cached.snapshot, globalVars: await loadGlobalVars(api) };
    }
  }

  const t0 = Date.now();
  const [varsResult, globalVarsResult, msgsResult, charResult] = await Promise.allSettled([
    loadVars(api, chatId),
    loadGlobalVars(api),
    api.chat.getMessages(),
    characterId
      ? api.characters.get(characterId)
      : Promise.resolve(null),
  ]);
  const tParallel = Date.now() - t0;

  let varsCache: Record<string, string | null> | undefined;
  if (varsResult.status === 'fulfilled') varsCache = varsResult.value;
  else log.warn(`loadVars failed — ${(varsResult.reason as { message?: string })?.message ?? varsResult.reason}`);

  let globalVars: Record<string, string | null> | undefined;
  if (globalVarsResult.status === 'rejected' && api.getGlobalVariables) throw globalVarsResult.reason;
  if (globalVarsResult.status === 'fulfilled') globalVars = globalVarsResult.value;
  else log.warn(`loadGlobalVars failed — ${(globalVarsResult.reason as { message?: string })?.message ?? globalVarsResult.reason}`);

  let messagesRaw: readonly HostMessage[] | undefined;
  if (msgsResult.status === 'fulfilled') messagesRaw = msgsResult.value;
  else log.warn(`getMessages failed — ${(msgsResult.reason as { message?: string })?.message ?? msgsResult.reason}`);

  let lorebook: LorebookCache | undefined;
  if (charResult.status === 'fulfilled' && charResult.value) {
    const char = charResult.value;
    const bookIds = Array.isArray(char.worldBookIds) ? char.worldBookIds : [];
    if (bookIds.length > 0 && api.worldInfo?.entries) {
      const tLore = Date.now();
      const entries: LorebookCache['entries'] = [];
      const lists = await Promise.allSettled(
        bookIds.map((bid) =>
          api.worldInfo!.entries.list(bid, { limit: 1000 }).then((res) => ({ bid, res })),
        ),
      );
      for (const r of lists) {
        if (r.status !== 'fulfilled' || !r.value.res || !Array.isArray(r.value.res.data)) continue;
        entries.push(...sortLorebookEntriesBySourceOrder(
          r.value.res.data.map((e) => ({
            ...e,
            worldBookId: e.worldBookId || r.value.bid,
          })),
        ));
      }
      lorebook = { entries, primaryBookId: bookIds[0] ?? null };
      log.debug(`lorebook fetched chat=${chatId ?? '<none>'} books=${bookIds.length} entries=${entries.length} elapsed=${Date.now() - tLore}ms`);
    } else {
      lorebook = { entries: [], primaryBookId: bookIds[0] ?? null };
    }
  } else if (charResult.status === 'rejected') {
    log.warn(`characters.get failed — ${(charResult.reason as { message?: string })?.message ?? charResult.reason}`);
  }

  const snapshot: TriggerRuntimePreloaded = {
    ...(varsCache !== undefined ? { varsCache } : {}),
    ...(globalVars !== undefined ? { globalVars } : {}),
    ...(messagesRaw !== undefined ? { messagesRaw } : {}),
    ...(lorebook !== undefined ? { lorebook } : {}),
  };

  if (chatId) {
    cache.set(chatId, { snapshot, ts: Date.now(), characterId: characterId ?? null, userId: api.userId });
  }

  log.trace(`preload.done chat=${chatId ?? '<none>'} parallel_fetch=${tParallel}ms ` +
      `total=${Date.now() - t0}ms ` +
      `vars=${varsCache ? Object.keys(varsCache).length : '<failed>'} ` +
      `globalVars=${globalVars ? Object.keys(globalVars).length : '<failed>'} ` +
      `msgs=${messagesRaw?.length ?? '<failed>'} ` +
      `lore_entries=${lorebook?.entries.length ?? '<failed>'} ` +
      `cached=${chatId ? 'yes' : 'no'}`,
  );

  return snapshot;
}
