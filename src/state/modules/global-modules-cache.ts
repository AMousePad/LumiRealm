const cache = new Map<string, readonly string[]>();

export function getGlobalModuleIds(userId: string | undefined): readonly string[] {
  if (!userId) return [];
  return cache.get(userId) ?? [];
}

export function setGlobalModuleIdsCache(userId: string | undefined, ids: readonly string[]): void {
  if (!userId) return;
  cache.set(userId, [...ids]);
}

export function clearGlobalModuleIdsCache(): void {
  cache.clear();
}
