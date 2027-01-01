import { computeEntrySourceHash } from '../core/mappers/lorebook-hash.js';
import { ANY_SECONDARY_KEY } from '../core/mappers/lorebook.js';

type Row = Readonly<Record<string, unknown>>;

/** The projection as it was while secondary keys were imported with the host's "all keys" default. */
export function beforeAnySecondaryKey<T>(projected: readonly T[]): readonly T[] {
  return projected.map((entry) => {
    const row = entry as Row;
    if (row['selective_logic'] !== ANY_SECONDARY_KEY) return entry;
    const old = { ...row, selective_logic: 0 };
    return { ...old, extensions: { ...row['extensions'] as Row, _risu_source_hash: computeEntrySourceHash(old) } } as T;
  });
}

/** New source hash by old one, for rows whose secondary keys need the new mode. */
export function anySecondaryKeyTargets(projected: readonly Row[]): ReadonlyMap<string, string> {
  const targets = new Map<string, string>();
  for (const entry of projected) {
    if (entry['selective_logic'] !== ANY_SECONDARY_KEY) continue;
    targets.set(computeEntrySourceHash({ ...entry, selective_logic: 0 }), computeEntrySourceHash(entry));
  }
  return targets;
}

export function anySecondaryKeyPatch(
  entry: { readonly selective_logic?: number; readonly extensions: Row | null },
  targets: ReadonlyMap<string, string>,
): { selective_logic: number; extensions: Row } | null {
  const stamp = entry.extensions?.['_risu_source_hash'];
  const target = typeof stamp === 'string' ? targets.get(stamp) : undefined;
  if (target === undefined || entry.selective_logic !== 0) return null;
  return { selective_logic: ANY_SECONDARY_KEY, extensions: { ...entry.extensions, _risu_source_hash: target } };
}
