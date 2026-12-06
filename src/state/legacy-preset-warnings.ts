export const LEGACY_PRESET_WARNED_PATH = 'lumirealm/legacy-preset-warned.json';

export interface LegacyPresetWarnedFile {
  readonly schema_version: 1;
  readonly preset_ids: readonly string[];
}

export interface PresetWarningStorageLike {
  getJson<T = unknown>(
    path: string,
    options?: { fallback?: T; userId?: string },
  ): Promise<T>;
  setJson(
    path: string,
    value: unknown,
    options?: { indent?: number; userId?: string },
  ): Promise<void>;
}

export function parseLegacyPresetWarned(raw: unknown): ReadonlySet<string> {
  if (!raw || typeof raw !== 'object') return new Set();
  const obj = raw as { schema_version?: unknown; preset_ids?: unknown };
  if (obj.schema_version !== 1) return new Set();
  if (!Array.isArray(obj.preset_ids)) return new Set();
  return new Set(obj.preset_ids.filter((x): x is string => typeof x === 'string'));
}

export async function readLegacyPresetWarned(
  storage: PresetWarningStorageLike,
  userId: string,
): Promise<ReadonlySet<string>> {
  try {
    const raw = await storage.getJson<unknown>(LEGACY_PRESET_WARNED_PATH, { fallback: null, userId });
    return parseLegacyPresetWarned(raw);
  } catch {
    return new Set();
  }
}

export async function markLegacyPresetWarned(
  storage: PresetWarningStorageLike,
  userId: string,
  presetId: string,
): Promise<{ readonly alreadyWarned: boolean }> {
  const existing = await readLegacyPresetWarned(storage, userId);
  if (existing.has(presetId)) return { alreadyWarned: true };
  const next: LegacyPresetWarnedFile = {
    schema_version: 1,
    preset_ids: [...existing, presetId],
  };
  await storage.setJson(LEGACY_PRESET_WARNED_PATH, next, { indent: 2, userId });
  return { alreadyWarned: false };
}
