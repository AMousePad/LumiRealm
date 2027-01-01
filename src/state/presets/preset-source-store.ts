import { hashRawPreset } from '../../core/preset/owned-metadata.js';
import type { RisuPresetRaw } from '../../core/preset/risup-decoder.js';

const SOURCE_DIR = 'lumirealm/presets';
const SCHEMA_VERSION = 1;

interface PresetSource {
  readonly presetId: string;
  readonly fileName: string;
  readonly sourceSha256: string;
  readonly raw: RisuPresetRaw;
}

export interface PresetSourceStorageLike {
  delete(path: string, userId?: string): Promise<void>;
  getJson<T = unknown>(path: string, options?: { fallback?: T; userId?: string }): Promise<T>;
  setJson(path: string, value: unknown, options?: { indent?: number; userId?: string }): Promise<void>;
}

export const presetSourcePath = (presetId: string): string => `${SOURCE_DIR}/${presetId}.json`;

/** Keeps the decoded original so that later versions can rebuild the preset without asking for the file. */
export async function writePresetSource(
  storage: PresetSourceStorageLike, userId: string, { presetId, fileName, sourceSha256, raw }: PresetSource,
): Promise<void> {
  await storage.setJson(presetSourcePath(presetId), {
    schema_version: SCHEMA_VERSION, preset_id: presetId, filename: fileName,
    imported_at: Date.now(), source_sha256: sourceSha256, raw,
  }, { userId });
}

/** Returns the stored original, or null when there is none or it no longer matches its own checksum. */
export async function readPresetSource(
  storage: PresetSourceStorageLike, userId: string, presetId: string,
): Promise<{ readonly sourceSha256: string; readonly raw: RisuPresetRaw } | null> {
  const stored = await storage.getJson<{
    schema_version?: unknown; preset_id?: unknown; source_sha256?: unknown; raw?: RisuPresetRaw;
  } | null>(presetSourcePath(presetId), { fallback: null, userId });
  const raw = stored?.raw;
  if (stored?.schema_version !== SCHEMA_VERSION || stored.preset_id !== presetId || !raw || typeof raw !== 'object') return null;
  const sourceSha256 = hashRawPreset(raw);
  return stored.source_sha256 === sourceSha256 ? { sourceSha256, raw } : null;
}

export async function deletePresetSource(storage: PresetSourceStorageLike, userId: string, presetId: string): Promise<void> {
  await storage.delete(presetSourcePath(presetId), userId);
}
