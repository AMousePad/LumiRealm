import type { HostApi } from '../host.js';
import { sortLorebookEntriesBySourceOrder, withModuleLorebooks, type LorebookCache } from './lorebook.js';

export interface LoadLorebookInput {
  readonly characterId: string | null | undefined;
  readonly preloaded: LorebookCache | undefined;
  readonly moduleLorebooks: readonly unknown[] | undefined;
}

export interface LoadedLorebook {
  readonly lorebook: LorebookCache;
  readonly timing: {
    characterMs: number;
    loreMs: number;
    books: number;
    entries: number;
    source: 'preloaded' | 'fetched';
  };
}

export async function loadRuntimeLorebook(api: HostApi, input: LoadLorebookInput): Promise<LoadedLorebook> {
  const lorebook: LorebookCache = { entries: [], primaryBookId: null };
  const timing: LoadedLorebook['timing'] = { characterMs: 0, loreMs: 0, books: 0, entries: 0, source: 'fetched' };
  if (input.preloaded) {
    lorebook.entries = input.preloaded.entries;
    lorebook.primaryBookId = input.preloaded.primaryBookId;
    timing.source = 'preloaded';
    timing.entries = lorebook.entries.length;
    timing.books = lorebook.primaryBookId ? 1 : 0;
  } else {
    try {
      if (input.characterId) {
        const characterStart = Date.now();
        const char = await api.characters.get(input.characterId);
        timing.characterMs = Date.now() - characterStart;
        const bookIds = char && Array.isArray(char.worldBookIds) ? char.worldBookIds : [];
        timing.books = bookIds.length;
        if (bookIds.length > 0 && api.worldInfo && api.worldInfo.entries) {
          lorebook.primaryBookId = bookIds[0] ?? null;
          const loreStart = Date.now();
          for (const bid of bookIds) {
            try {
              const res = await api.worldInfo.entries.list(bid, { limit: 1000 });
              if (res && Array.isArray(res.data)) {
                timing.entries += res.data.length;
                lorebook.entries.push(...sortLorebookEntriesBySourceOrder(
                  res.data.map((e) => ({ ...e, worldBookId: e.worldBookId || bid })),
                ));
              }
            } catch { /* skip */ }
          }
          timing.loreMs = Date.now() - loreStart;
        }
      }
    } catch { /* world_books permission not granted */ }
  }
  const modules: unknown = input.moduleLorebooks ?? [];
  const extra = Array.isArray(modules)
    ? modules
    : modules && typeof modules === 'object'
      ? Object.values(modules as Record<string, unknown>).flat()
      : [];
  lorebook.entries = withModuleLorebooks(lorebook.entries, extra);
  return { lorebook, timing };
}
