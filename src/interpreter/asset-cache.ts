import type { AssetIndexEntry } from '../core/payload/types.js';

export interface AssetIndexes {
  readonly assets: Readonly<Record<string, AssetIndexEntry>>;
  readonly emotions: Readonly<Record<string, AssetIndexEntry>>;
}

const byChat = new Map<string, AssetIndexes>();

export function setActiveAssetIndexes(chatId: string, indexes: AssetIndexes): void {
  byChat.set(chatId, indexes);
}

export function clearActiveAssetIndexes(chatId: string): void {
  byChat.delete(chatId);
}

export function getActiveAssetIndexes(
  chatId: string | null | undefined,
): AssetIndexes | null {
  if (!chatId) return null;
  return byChat.get(chatId) ?? null;
}

export function resetAllAssetIndexes(): void {
  byChat.clear();
}
