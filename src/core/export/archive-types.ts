export const LUMIREALM_SIDECAR_ENTRY = "lumirealm.json" as const;

export const LUMIREALM_ARCHIVE_SCHEMA_VERSION = 1 as const;

type ArchiveKind = "character" | "module";

export interface ArchiveAssetRef {
  readonly name: string;
  readonly path: string;
  readonly ext?: string;
}

interface ModuleArchivePayload {
  readonly id: string;
  readonly filename: string;
  readonly module: unknown;
  readonly assets: readonly ArchiveAssetRef[];
  readonly icon?: ArchiveAssetRef;
  readonly translator_schema_version?: number;
  readonly translations?: unknown;
}

interface CharacterArchivePayload {
  readonly character_id: string;
  readonly envelope: unknown;
  readonly world_book_entries: readonly unknown[];
  readonly regex_scripts: readonly unknown[];
  readonly assets: readonly ArchiveAssetRef[];
  readonly emotions: readonly ArchiveAssetRef[];
  readonly cc_assets?: readonly ArchiveAssetRef[];
  readonly avatar?: ArchiveAssetRef;
  readonly divergences: readonly string[];
}

export interface LumirealmArchiveSidecar {
  readonly schema_version: typeof LUMIREALM_ARCHIVE_SCHEMA_VERSION;
  readonly kind: ArchiveKind;
  readonly exported_at: number;
  readonly extension_version: string;
  readonly module?: ModuleArchivePayload;
  readonly character?: CharacterArchivePayload;
}

export function isLumirealmSidecar(v: unknown): v is LumirealmArchiveSidecar {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (o["schema_version"] !== LUMIREALM_ARCHIVE_SCHEMA_VERSION) return false;
  return o["kind"] === "character" || o["kind"] === "module";
}

type ArchiveLevel = 0 | 6;

interface PlannedTextEntry {
  readonly kind: "text";
  readonly path: string;
  readonly text: string;
  readonly level: ArchiveLevel;
}

interface PlannedBinaryEntry {
  readonly kind: "binary";
  readonly path: string;
  readonly latin1: string;
  readonly level: ArchiveLevel;
}

interface PlannedImageEntry {
  readonly kind: "image";
  readonly path: string;
  readonly imageId: string;
  readonly level: ArchiveLevel;
  readonly metaPath: string;
}

export type PlannedEntry = PlannedTextEntry | PlannedBinaryEntry | PlannedImageEntry;

export interface ArchivePlan {
  readonly fileName: string;
  readonly entries: readonly PlannedEntry[];
  readonly missingAssets: readonly string[];
}
