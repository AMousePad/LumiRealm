declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import type { ExportHandlerDeps } from '../handlers/export.js';
import { characterStore } from './stores.js';

const PAGE_SIZE = 200;

export const readCharacterForExport: ExportHandlerDeps['readCharacterForExport'] = async (characterId, userId) => {
  const fetched = await characterStore.read(characterId, userId);
  if (!fetched || !fetched.data) return null;
  const character = fetched.character as unknown as Record<string, unknown>;
  return {
    character: character as never,
    data: fetched.data,
    worldBookIds: Array.isArray(character['world_book_ids'])
      ? (character['world_book_ids'] as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
  };
};

export const listCharacterRegexRows: ExportHandlerDeps['listCharacterRegexRows'] = async (characterId, userId) => {
  const out: Record<string, unknown>[] = [];
  let offset = 0;
  while (true) {
    const page = await spindle.regex_scripts.list({ userId, limit: PAGE_SIZE, offset });
    if (!Array.isArray(page.data) || page.data.length === 0) break;
    for (const r of page.data) {
      const row = r as unknown as Record<string, unknown> & { metadata?: { _risu?: { module_id?: unknown } } };
      if (row['scope'] !== 'character' || row['scope_id'] !== characterId) continue;
      const mid = row.metadata?._risu?.module_id;
      if (typeof mid === 'string' && mid.length > 0) continue;
      out.push(row);
    }
    offset += page.data.length;
    if (typeof page.total === 'number' && offset >= page.total) break;
  }
  return out.sort((a, b) => Number(a['sort_order'] ?? 0) - Number(b['sort_order'] ?? 0));
};

export const listWorldBookEntries: ExportHandlerDeps['listWorldBookEntries'] = async (wbId, userId) => {
  const out: unknown[] = [];
  let offset = 0;
  while (true) {
    const page = await spindle.world_books.entries.list(wbId, { limit: PAGE_SIZE, offset, userId });
    if (!Array.isArray(page.data) || page.data.length === 0) break;
    out.push(...page.data);
    if (page.data.length < PAGE_SIZE) break;
    offset += page.data.length;
  }
  return out as never;
};
