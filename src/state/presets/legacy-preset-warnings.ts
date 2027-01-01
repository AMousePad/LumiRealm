export const LEGACY_PRESET_WARNED_PATH = 'lumirealm/legacy-preset-warned.json';

export interface PresetWarningStorageLike {
  getJson<T = unknown>(path: string, options?: { fallback?: T; userId?: string }): Promise<T>;
  setJson(path: string, value: unknown, options?: { indent?: number; userId?: string }): Promise<void>;
}

function warnedIds(raw: unknown): ReadonlySet<string> {
  const file = raw as { schema_version?: unknown; preset_ids?: unknown } | null;
  if (file?.schema_version !== 1 || !Array.isArray(file.preset_ids)) return new Set();
  return new Set(file.preset_ids.filter((id): id is string => typeof id === 'string'));
}

/** Returns whether the user has not been told about this preset before. */
export async function markLegacyPresetWarned(
  storage: PresetWarningStorageLike, userId: string, presetId: string,
): Promise<boolean> {
  const warned = warnedIds(await storage.getJson<unknown>(LEGACY_PRESET_WARNED_PATH, { fallback: null, userId }));
  if (warned.has(presetId)) return false;
  await storage.setJson(LEGACY_PRESET_WARNED_PATH, { schema_version: 1, preset_ids: [...warned, presetId] }, { indent: 2, userId });
  return true;
}
