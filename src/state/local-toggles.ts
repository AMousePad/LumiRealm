// Risu's per-chat "Local Toggles": while enabled, toggle changes stay with the chat and override the shared values.

export const LOCAL_TOGGLES_KEY = 'lumirealm_local_toggles';

export interface LocalToggles {
  readonly enabled: boolean;
  readonly values: Readonly<Record<string, string>>;
}

const NONE: LocalToggles = { enabled: false, values: {} };
const chats = new Map<string, { readonly ownerUserId: string; readonly toggles: LocalToggles }>();

export function readLocalToggles(metadata: unknown): LocalToggles {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.[LOCAL_TOGGLES_KEY] as Partial<LocalToggles> | undefined;
  if (!raw || typeof raw !== 'object') return NONE;
  const values = raw.values && typeof raw.values === 'object' ? raw.values : {};
  return { enabled: raw.enabled === true,
    values: Object.fromEntries(Object.entries(values).filter(([key, value]) => key.startsWith('toggle_') && typeof value === 'string')) };
}

export function recordLocalToggles(chatId: string, userId: string, toggles: LocalToggles): void {
  chats.set(chatId, { ownerUserId: userId, toggles });
}

export function localToggles(chatId: string, userId: string): LocalToggles {
  const hit = chats.get(chatId);
  return hit && userId && hit.ownerUserId === userId ? hit.toggles : NONE;
}

/** Values that override every other source. Risu treats an empty pin as absent. */
export function pinnedToggleValues(chatId: string, userId: string): Record<string, string> {
  return Object.fromEntries(Object.entries(localToggles(chatId, userId).values).filter(([, value]) => value !== '' && value !== 'null'));
}
