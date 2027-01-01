interface PresetToggleSnapshot {
  readonly ownerUserId: string;
  readonly presetId: string | null;
  readonly values: Record<string, string>;
}

const snapshots = new Map<string, PresetToggleSnapshot>();

function toggleValues(promptVariables: unknown): Record<string, string> | null {
  if (!promptVariables || typeof promptVariables !== 'object' || Array.isArray(promptVariables)) {
    return null;
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(promptVariables as Record<string, unknown>)) {
    if (!key.startsWith('toggle_')) continue;
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    out[key] = String(value);
  }
  return out;
}

// An env without a preset keeps the last snapshot. A different preset replaces it, so old toggles do not
// linger.
export function recordPresetToggleValues(
  chatId: string,
  userId: string,
  presetId: unknown,
  promptVariables: unknown,
): void {
  const id = typeof presetId === 'string' && presetId.length > 0 ? presetId : null;
  const values = toggleValues(promptVariables);
  const current = snapshots.get(chatId);
  if (id === null && values === null) return;
  if (values === null && current?.ownerUserId === userId && current.presetId === id) return;
  snapshots.set(chatId, { ownerUserId: userId, presetId: id, values: values ?? {} });
}

const definitionDefaults = new Map<string, { readonly ownerUserId: string; readonly values: Readonly<Record<string, string>> }>();

export function recordToggleDefaults(chatId: string, userId: string, values: Readonly<Record<string, string>> = {}): void {
  definitionDefaults.set(chatId, { ownerUserId: userId, values });
}

export function toggleDefinitionDefaults(chatId: string, userId: string): Readonly<Record<string, string>> {
  const hit = definitionDefaults.get(chatId);
  return hit && userId && hit.ownerUserId === userId ? hit.values : {};
}

export function baseToggleValues(chatId: string, userId: string): Record<string, string> {
  return { ...toggleDefinitionDefaults(chatId, userId), ...presetToggleValues(chatId, userId) };
}

export function presetToggleValues(chatId: string, userId: string): Record<string, string> {
  const hit = snapshots.get(chatId);
  if (!hit || !userId || hit.ownerUserId !== userId) return {};
  return hit.values;
}

export function resetPresetToggleValues(chatId?: string): void {
  for (const store of [snapshots, definitionDefaults]) {
    if (chatId === undefined) store.clear();
    else store.delete(chatId);
  }
}
