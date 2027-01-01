interface PresetToggleSnapshot {
  readonly ownerUserId: string;
  readonly presetId: string | null;
  readonly values: Record<string, string>;
  readonly overrides: Record<string, string>;
}

const snapshots = new Map<string, PresetToggleSnapshot>();

export function extractToggleValues(promptVariables: unknown): Record<string, string> | null {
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
  promptVariableDefaults?: unknown,
  commit = true,
): PresetToggleSnapshot | undefined {
  const id = typeof presetId === 'string' && presetId.length > 0 ? presetId : null;
  const values = extractToggleValues(promptVariables);
  const defaults = extractToggleValues(promptVariableDefaults);
  const current = snapshots.get(chatId);
  if (id === null && values === null) return userId && current?.ownerUserId === userId ? current : undefined;
  if (values === null && current?.ownerUserId === userId && current.presetId === id) return current;

  const nextValues = values ?? {};
  const samePreset = current?.ownerUserId === userId && current.presetId === id;
  const overrides: Record<string, string> = samePreset ? { ...current.overrides } : {};

  for (const [key, val] of Object.entries(nextValues)) {
    if (defaults !== null && Object.prototype.hasOwnProperty.call(defaults, key) && defaults[key] !== val) {
      overrides[key] = val;
    } else if (samePreset && Object.prototype.hasOwnProperty.call(current.values, key) && current.values[key] !== val) {
      overrides[key] = val;
    } else if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      overrides[key] = val;
    }
  }
  for (const key of Object.keys(overrides)) {
    if (!Object.prototype.hasOwnProperty.call(nextValues, key)) {
      delete overrides[key];
    }
  }

  const snapshot = { ownerUserId: userId, presetId: id, values: nextValues, overrides };
  if (commit && userId) snapshots.set(chatId, snapshot);
  return snapshot;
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

export function presetToggleOverrides(chatId: string, userId: string): Record<string, string> {
  const hit = snapshots.get(chatId);
  if (!hit || !userId || hit.ownerUserId !== userId) return {};
  return hit.overrides;
}

export function clearPresetToggleOverride(userId: string, key: string): void {
  if (!userId) return;
  for (const snap of snapshots.values()) {
    if (snap.ownerUserId === userId && Object.prototype.hasOwnProperty.call(snap.overrides, key)) {
      delete snap.overrides[key];
    }
  }
}

export function resetPresetToggleValues(chatId?: string): void {
  for (const store of [snapshots, definitionDefaults]) {
    if (chatId === undefined) store.clear();
    else store.delete(chatId);
  }
}
