import { TranslationError } from '../core/errors.js';
import { hashRawPreset } from '../core/preset/owned-metadata.js';
import type { RisuPresetRaw } from '../core/preset/risup-decoder.js';

export const PRESETS_SOURCE_DIR = 'lumirealm/presets';
export const PRESET_SOURCE_SCHEMA_VERSION = 1 as const;

export interface StoredPresetSource {
  readonly schema_version: typeof PRESET_SOURCE_SCHEMA_VERSION;
  readonly preset_id: string;
  readonly filename: string;
  readonly imported_at: number;
  readonly source_sha256: string;
  readonly raw: RisuPresetRaw;
}

export interface PresetSourceStorageLike {
  delete(path: string, userId?: string): Promise<void>;
  list(prefix: string, userId?: string): Promise<readonly string[]>;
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

export function presetSourcePath(presetId: string): string {
  return `${PRESETS_SOURCE_DIR}/${presetId}.json`;
}

export async function writePresetSource(
  storage: PresetSourceStorageLike,
  userId: string,
  record: StoredPresetSource,
): Promise<void> {
  await storage.setJson(presetSourcePath(record.preset_id), record, { userId });
}

export async function readPresetSource(
  storage: PresetSourceStorageLike,
  userId: string,
  presetId: string,
): Promise<StoredPresetSource | null> {
  const raw = await storage.getJson<unknown>(presetSourcePath(presetId), {
    fallback: null,
    userId,
  });
  if (raw == null) return null;
  const rec = raw as Partial<StoredPresetSource>;
  if (
    rec.schema_version !== PRESET_SOURCE_SCHEMA_VERSION ||
    rec.preset_id !== presetId ||
    !rec.raw ||
    typeof rec.raw !== 'object' ||
    Array.isArray(rec.raw) ||
    rec.source_sha256 !== hashRawPreset(rec.raw)
  ) {
    throw new TranslationError('risup/archive_invalid', 'The archived preset source is damaged or belongs to another preset.');
  }
  return rec as StoredPresetSource;
}

export async function deletePresetSource(
  storage: PresetSourceStorageLike,
  userId: string,
  presetId: string,
): Promise<void> {
  await storage.delete(presetSourcePath(presetId), userId);
}

export async function listPresetSourceIds(
  storage: PresetSourceStorageLike,
  userId: string,
): Promise<string[]> {
  const files = await storage.list(`${PRESETS_SOURCE_DIR}/`, userId);
  const ids: string[] = [];
  const prefix = `${PRESETS_SOURCE_DIR}/`;
  for (const path of files) {
    const clean = path.startsWith(prefix) ? path.slice(prefix.length) : path;
    if (!clean.endsWith('.json') || clean.includes('/')) continue;
    const id = clean.slice(0, -'.json'.length);
    if (id.length > 0) ids.push(id);
  }
  return ids;
}

export async function pruneOrphanPresetSources(
  storage: PresetSourceStorageLike,
  userId: string,
  livePresetIds: ReadonlySet<string>,
): Promise<number> {
  const storedIds = await listPresetSourceIds(storage, userId);
  let deleted = 0;
  for (const id of storedIds) {
    if (livePresetIds.has(id)) continue;
    await deletePresetSource(storage, userId, id);
    deleted += 1;
  }
  return deleted;
}
