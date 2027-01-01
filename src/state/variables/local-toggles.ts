import { presetToggleOverrides } from './preset-toggle-values.js';

declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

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

/** Reads the saved state. A save that finished during the read is newer, so it is kept. */
export async function loadLocalToggles(chatId: string, userId: string): Promise<LocalToggles | null> {
  const before = chats.get(chatId);
  const chat = await spindle.chats.get(chatId, userId);
  if (!chat) return null;
  if (chats.get(chatId) === before) recordLocalToggles(chatId, userId, readLocalToggles(chat.metadata));
  return localToggles(chatId, userId);
}

export function recordLocalToggles(chatId: string, userId: string, toggles: LocalToggles): void {
  chats.set(chatId, { ownerUserId: userId, toggles });
}

export function localToggles(chatId: string, userId: string): LocalToggles {
  const hit = chats.get(chatId);
  return hit && userId && hit.ownerUserId === userId ? hit.toggles : NONE;
}

export function withoutPin(toggles: LocalToggles, key: string): LocalToggles {
  if (!Object.hasOwn(toggles.values, key)) return toggles;
  const { [key]: _removed, ...values } = toggles.values;
  return { ...toggles, values };
}

// A pin belongs to one chat, so it also wins over an edit made in the preset.
export function overridingToggleValues(chatId: string, userId: string): Record<string, string> {
  return { ...presetToggleOverrides(chatId, userId), ...pinnedToggleValues(chatId, userId) };
}

export function pinnedToggleValues(chatId: string, userId: string): Record<string, string> {
  return Object.fromEntries(Object.entries(localToggles(chatId, userId).values).filter(([, value]) => value !== '' && value !== 'null'));
}
