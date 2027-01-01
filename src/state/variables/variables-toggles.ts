declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import type { ActiveCard } from '../../interpreter/dispatch.js';
import type { AttributionWire, BackendToFrontend, SidebarToggleWire } from '../../types/messages.js';
import type { LumirealmCharacterData } from '../../core/payload/types.js';
import { resolveEffectiveModuleIds, type ModuleEnvelope } from '../modules/modules-store.js';
import { getGlobalModuleIds } from '../modules/global-modules-cache.js';
import { readCharacterToggleDsl } from '../characters/lumirealm-character.js';
import {
  CHARACTER_TOGGLE_OWNER,
  extractToggleKeys,
  parseToggleSyntax,
  type SidebarToggle,
} from '../../core/toggle-syntax.js';
import { expectChatChange } from '../chat/own-chat-change.js';
import type { RuntimeStateCommand } from '../../frontend-lua/state-contract.js';
import { invalidateRecentFlush } from '../chat/recent-flush-cache.js';
import { invalidateMacroInterceptorForChat } from '../chat/macro-interceptor-cache.js';
import type { VariableStateStore } from './variables-state.js';
import type { ToggleStateStore } from './toggle-state.js';
import { initializeTogglePreferences, readEffectiveGlobals, writeTogglePreference } from './toggle-preferences.js';
import { presetToggleValues } from './preset-toggle-values.js';
import { LOCAL_TOGGLES_KEY, loadLocalToggles, localToggles, pinnedToggleValues, recordLocalToggles, withoutPin, type LocalToggles } from './local-toggles.js';
import { runChatMetadataExclusive } from '../chat/chat-metadata-queue.js';

function sanitizeVarMap(raw: unknown): Record<string, string | null> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k !== 'string') continue;
    if (v === undefined) continue;
    if (v === null) {
      out[k] = null;
    } else if (typeof v === 'string') {
      out[k] = v;
    } else {
      try { out[k] = String(v); } catch { out[k] = ''; }
    }
  }
  return out;
}

function toggleToWire(
  t: SidebarToggle,
  moduleId: string,
  toggleTranslations: Readonly<Record<string, string>>,
): SidebarToggleWire {
  const tx = (s: string | undefined): string | undefined => {
    if (s === undefined || s.length === 0) return undefined;
    const cached = toggleTranslations[s];
    return cached !== undefined && cached !== s ? cached : undefined;
  };
  const translatedValue = tx(t.value);
  const base = {
    moduleId,
    ...(translatedValue !== undefined ? { translatedValue } : {}),
  };
  switch (t.type) {
    case 'group':
    case 'groupEnd':
    case 'divider':
      return {
        type: t.type,
        ...(t.key !== undefined ? { key: t.key } : {}),
        ...(t.value !== undefined ? { value: t.value } : {}),
        ...base,
      };
    case 'caption':
      return {
        type: 'caption',
        ...(t.key !== undefined ? { key: t.key } : {}),
        value: t.value ?? '',
        ...base,
      };
    case 'select': {
      const optionsMap: Record<string, string> = {};
      for (const opt of t.options) {
        const cached = toggleTranslations[opt];
        if (cached !== undefined && cached !== opt) optionsMap[opt] = cached;
      }
      return {
        type: 'select',
        key: t.key,
        value: t.value,
        options: [...t.options],
        ...(Object.keys(optionsMap).length > 0
          ? { translatedOptionsByOriginal: optionsMap }
          : {}),
        ...base,
      };
    }
    case undefined:
    case 'text':
    case 'textarea':
      return {
        type: t.type ?? 'checkbox',
        key: t.key,
        value: t.value,
        ...(t.options !== undefined ? { options: [...t.options] } : {}),
        ...base,
      };
  }
}

export interface VariablesTogglesDeps {
  readonly visibleChatForUser?: (userId: string) => string | undefined;
  readonly invalidateUserToggleReaders?: (userId: string) => void;
  readonly translateLang: string;
  readonly variableState: VariableStateStore;
  readonly toggleState: ToggleStateStore;
  readonly readLumirealm: (
    characterId: string,
    userId: string,
  ) => Promise<{
    readonly data: LumirealmCharacterData | null;
    readonly risuai?: Readonly<Record<string, unknown>>;
    readonly character?: { readonly name?: string };
  } | null>;
  readonly readAttachedModuleEnvelopes: (
    userId: string,
    attachedIds: readonly string[],
  ) => Promise<readonly ModuleEnvelope[]>;
  readonly ensureActiveCardForChat: (
    chatId: string,
    characterId: string | null,
    userId: string | undefined,
  ) => Promise<ActiveCard | null>;
  readonly refreshBgHtml: (active: ActiveCard, chatId: string, userId: string | undefined) => Promise<void>;
  readonly send: (msg: BackendToFrontend, userId: string | undefined) => void;
  readonly pushDisplaySnapshot?: (
    active: ActiveCard,
    chatId: string,
    userId: string,
    vars: import('../../display/snapshot.js').DisplaySnapshot['vars'],
    opts?: { force?: boolean; guiReload?: boolean },
  ) => void;
  readonly log: {
    readonly info: (m: string) => void;
    readonly warn: (m: string) => void;
    readonly debug: (m: string) => void;
  };
  readonly errMsg: (e: unknown) => string;
}

export interface VariablesTogglesService {
  readonly refreshVariables: (
    active: ActiveCard,
    chatId: string,
    userId: string | undefined,
    opts?: { force?: boolean; guiReload?: boolean },
  ) => Promise<void>;
  readonly writeLocalVariable: (
    chatId: string,
    key: string,
    value: string | null,
    userId: string,
  ) => Promise<{ ok: boolean; reason?: string }>;
  readonly refreshToggleDefinitions: (
    active: ActiveCard,
    chatId: string,
    userId: string | undefined,
    opts?: { force?: boolean },
  ) => Promise<void>;
  readonly setLocalTogglesEnabled: (chatId: string, enabled: boolean, userId: string) => Promise<{ ok: boolean; reason?: string }>;
  readonly removeLocalToggle: (chatId: string, key: string, userId: string) => Promise<{ ok: boolean; reason?: string }>;
  readonly writeToggleValue: (
    chatId: string,
    key: string,
    value: string | null,
    userId: string,
  ) => Promise<{ ok: boolean; reason?: string }>;
}

export function createVariablesTogglesService(deps: VariablesTogglesDeps): VariablesTogglesService {
  const {
    translateLang,
    variableState,
    toggleState,
    readLumirealm,
    readAttachedModuleEnvelopes,
    ensureActiveCardForChat,
    refreshBgHtml,
    send,
    log,
    errMsg,
  } = deps;

  async function refreshVariables(
    active: ActiveCard,
    chatId: string,
    userId: string | undefined,
    opts?: { force?: boolean; guiReload?: boolean },
  ): Promise<void> {
    if (userId === undefined) {
      log.debug(`variables.refresh: skip chat=${chatId},userId not yet captured`);
      return;
    }
    let chat: { metadata?: unknown } | null = null;
    try {
      chat = (await spindle.chats.get(chatId, userId)) as { metadata?: unknown } | null;
    } catch (err) {
      log.warn(`variables.refresh: chats.get failed chat=${chatId}: ${errMsg(err)}`);
      return;
    }
    const meta = (chat?.metadata ?? {}) as {
      macro_variables?: { global?: unknown };
      chat_variables?: unknown;
    };
    const legacyGlobals = sanitizeVarMap(meta.macro_variables?.global);
    if (deps.visibleChatForUser?.(userId) === chatId) {
      await initializeTogglePreferences(userId, legacyGlobals);
    }
    const scopes = {
      local: sanitizeVarMap(meta.chat_variables),
      global: await readEffectiveGlobals(userId, legacyGlobals, presetToggleValues(chatId, userId), pinnedToggleValues(chatId, userId)),
      chat: sanitizeVarMap(undefined),
    };
    // FE Default subtab needs both effective and card-side defaults to flag overridden entries and offer "Reset to card default".
    const cardSide = active.card.risuPayload.scriptstate_defaults ?? {};
    const overrides = active.lumirealm.user_overrides.default_variables_overrides ?? {};
    const defaults: Record<string, string> = { ...cardSide, ...overrides };
    const local = localToggles(chatId, userId);
    const result = variableState.applySnapshot(chatId, scopes, defaults);
    if (result.changed || opts?.force) {
      send({
        type: 'set_variables',
        chatId,
        seq: result.entry.seq,
        scopes: result.entry.scopes,
        defaults: result.entry.defaults,
        defaultsCardSide: cardSide,
        characterId: active.card.character_id,
        localToggles: { enabled: local.enabled, pinned: Object.keys(pinnedToggleValues(chatId, userId)) },
        ts: result.entry.ts,
      }, userId);
      const counts =
        `local=${Object.keys(scopes.local).length} ` +
        `global=${Object.keys(scopes.global).length} ` +
        `chat=${Object.keys(scopes.chat).length} ` +
        `defaults=${Object.keys(defaults).length} ` +
        `overrides=${Object.keys(overrides).length}`;
      log.info(
        `variables.refresh: pushed chat=${chatId} seq=${result.entry.seq} ` +
          `${counts} forced=${!!opts?.force}`,
      );
    } else {
      log.debug(`variables.refresh: unchanged chat=${chatId} seq=${result.entry.seq}`);
    }
    deps.pushDisplaySnapshot?.(active, chatId, userId, scopes, opts);
  }

  async function writeLocalVariable(
    chatId: string,
    key: string,
    value: string | null,
    userId: string,
  ): Promise<{ ok: boolean; reason?: string }> {
    const trimmedKey = key.trim();
    if (trimmedKey.length === 0) {
      return { ok: false, reason: 'variable name cannot be empty' };
    }
    const active = await ensureActiveCardForChat(chatId, null, userId);
    if (!active) {
      return { ok: false, reason: 'not a Risu-imported chat' };
    }

    const early = await runChatMetadataExclusive(chatId, async (): Promise<{ ok: boolean; reason?: string } | null> => {
      let chat: { metadata?: unknown } | null;
      try {
        chat = (await spindle.chats.get(chatId, userId)) as { metadata?: unknown } | null;
      } catch (err) {
        return { ok: false, reason: `chats.get failed: ${errMsg(err)}` };
      }
      const meta = (chat?.metadata ?? {}) as Record<string, unknown>;
      const cv = (meta['chat_variables'] && typeof meta['chat_variables'] === 'object'
        ? { ...(meta['chat_variables'] as Record<string, unknown>) }
        : {}) as Record<string, unknown>;

      if (value === null) {
        if (!Object.prototype.hasOwnProperty.call(cv, trimmedKey)) {
          return { ok: true };
        }
        delete cv[trimmedKey];
      } else {
        // Coerce to string. Empty string is allowed (matches `setvar X ""`).
        cv[trimmedKey] = String(value);
      }

      try {
        expectChatChange(chatId);
        await spindle.chats.update(
          chatId,
          { metadata: { ...meta, chat_variables: cv } as never },
          userId,
        );
      } catch (err) {
        return { ok: false, reason: `chats.update failed: ${errMsg(err)}` };
      }
      return null;
    });
    if (early) return early;

    invalidateMacroInterceptorForChat(chatId);
    invalidateRecentFlush(chatId);
    await refreshBgHtml(active, chatId, userId);
    await refreshVariables(active, chatId, userId, { force: true });

    log.info(
      `variables.write: chat=${chatId} key=${trimmedKey} ` +
        (value === null ? 'deleted' : `len=${String(value).length}`),
    );
    return { ok: true };
  }

  async function loadToggleDsl(
    characterId: string,
    userId: string,
  ): Promise<{
    wireRows: readonly SidebarToggleWire[];
    attribution: Record<string, AttributionWire>;
    keyCount: number;
  }> {
    const fetched = await readLumirealm(characterId, userId);
    if (!fetched || !fetched.data) return { wireRows: [], attribution: {}, keyCount: 0 };
    const attachedIds = resolveEffectiveModuleIds(
      getGlobalModuleIds(userId),
      fetched.data.user_overrides.attached_module_ids,
    );
    const envelopes = attachedIds.length > 0
      ? await readAttachedModuleEnvelopes(userId, attachedIds)
      : [];

    const attribution: Record<string, AttributionWire> = {};
    const wireRows: SidebarToggleWire[] = [];
    let keyCount = 0;

    const appendDsl = (
      dsl: string,
      ownerId: string,
      ownerName: string,
      toggleTranslations: Readonly<Record<string, string>> = {},
      translatedName?: string,
    ): void => {
      if (!dsl) return;
      const localFlat: readonly SidebarToggle[] = parseToggleSyntax(dsl);
      if (localFlat.length === 0) return;

      const entry: AttributionWire = {
        name: ownerName,
        moduleId: ownerId,
        ...(translatedName && translatedName.length > 0 ? { translatedName } : {}),
      };
      const keys = extractToggleKeys(localFlat);
      for (const k of keys) {
        if (!Object.prototype.hasOwnProperty.call(attribution, k)) {
          attribution[k] = entry;
        }
      }
      keyCount += keys.length;

      for (const t of localFlat) {
        wireRows.push(toggleToWire(t, ownerId, toggleTranslations));
      }
    };

    for (const env of envelopes) {
      const m = env.module as { customModuleToggle?: unknown; name?: unknown };
      const dsl = typeof m.customModuleToggle === 'string' ? m.customModuleToggle : '';
      const ownerName = typeof m.name === 'string' && m.name.length > 0 ? m.name : env.id;
      appendDsl(
        dsl,
        env.id,
        ownerName,
        env.translations?.[translateLang]?.toggles ?? {},
        env.translations?.[translateLang]?.name,
      );
    }

    appendDsl(
      readCharacterToggleDsl(fetched.data, fetched.risuai ?? {}),
      `${CHARACTER_TOGGLE_OWNER}${characterId}`,
      fetched.character?.name || 'Character',
      fetched.data.translations?.[translateLang]?.toggles ?? {},
      fetched.data.translations?.[translateLang]?.name,
    );

    return { wireRows, attribution, keyCount };
  }

  async function refreshToggleDefinitions(
    active: ActiveCard,
    chatId: string,
    userId: string | undefined,
    opts?: { force?: boolean },
  ): Promise<void> {
    if (userId === undefined) {
      log.debug(`toggles.refresh: skip chat=${chatId},userId not yet captured`);
      return;
    }
    const { wireRows, attribution, keyCount } = await loadToggleDsl(
      active.card.character_id,
      userId,
    );
    const result = toggleState.applySnapshot(chatId, wireRows, attribution);
    if (result.changed || opts?.force) {
      send({
        type: 'set_toggle_definitions',
        chatId,
        seq: result.entry.seq,
        toggles: result.entry.toggles,
        attribution: result.entry.attribution,
        ts: result.entry.ts,
      }, userId);
      log.info(
        `toggles.refresh: pushed chat=${chatId} seq=${result.entry.seq} ` +
          `count=${wireRows.length} keys=${keyCount} forced=${!!opts?.force}`,
      );
    } else {
      log.debug(`toggles.refresh: unchanged chat=${chatId} seq=${result.entry.seq}`);
    }
  }

  async function writeToggleValue(
    chatId: string,
    key: string,
    value: string | null,
    userId: string,
  ): Promise<{ ok: boolean; reason?: string }> {
    if (key === '') {
      return { ok: false, reason: 'toggle key cannot be empty' };
    }
    const active = await ensureActiveCardForChat(chatId, null, userId);
    if (!active) {
      return { ok: false, reason: 'not a Risu-imported chat' };
    }

    let chat: { metadata?: unknown } | null;
    try {
      chat = (await spindle.chats.get(deps.visibleChatForUser?.(userId) ?? chatId, userId)) as { metadata?: unknown } | null;
    } catch (err) {
      return { ok: false, reason: `chats.get failed: ${errMsg(err)}` };
    }
    const meta = (chat?.metadata ?? {}) as Record<string, unknown>;
    const legacyGlobals = sanitizeVarMap((meta['macro_variables'] as { global?: unknown } | undefined)?.global);
    const storeKey = `toggle_${key}`;
    let pinned = false;
    const local = await updateLocalToggles(active, chatId, userId, (current) => {
      pinned = current.enabled && value !== null;
      return pinned ? { ...current, values: { ...current.values, [storeKey]: value! } } : withoutPin(current, storeKey);
    });
    if (!local.ok || pinned) return local;
    try {
      await writeTogglePreference(userId, storeKey, value, legacyGlobals);
    } catch (err) {
      return { ok: false, reason: `toggle preferences write failed: ${errMsg(err)}` };
    }

    deps.invalidateUserToggleReaders?.(userId);
    send({ type: 'toggle_preferences_changed', chatId }, userId);
    invalidateMacroInterceptorForChat(chatId);
    await refreshBgHtml(active, chatId, userId);
    await refreshVariables(active, chatId, userId, { force: true });

    log.info(
      `toggles.write: chat=${chatId} key=${storeKey} ` +
        (value === null ? 'deleted' : `len=${String(value).length}`),
    );
    return { ok: true };
  }

  const localToggleUpdates = new Map<string, Promise<boolean>>();

  async function updateLocalToggles(
    active: ActiveCard,
    chatId: string,
    userId: string,
    change: (current: LocalToggles) => LocalToggles,
  ): Promise<{ ok: boolean; reason?: string }> {
    const update = async (): Promise<boolean> => {
      // Built from the saved state because the in-memory copy can be stale, and this replaces the whole value.
      const previous = await loadLocalToggles(chatId, userId);
      if (!previous) throw new Error('chat not found');
      const next = change(previous);
      if (next === previous) return false;
      const host = spindle as typeof spindle & { runtimeState: { write(chatId: string, command: RuntimeStateCommand, userId: string): Promise<unknown> } };
      expectChatChange(chatId);
      await host.runtimeState.write(chatId, { kind: 'chat.metadata', key: LOCAL_TOGGLES_KEY, value: next }, userId);
      recordLocalToggles(chatId, userId, next);
      return true;
    };
    const queued = (localToggleUpdates.get(chatId) ?? Promise.resolve()).then(update, update);
    localToggleUpdates.set(chatId, queued);
    try {
      if (!await queued) return { ok: true };
    } catch (err) {
      return { ok: false, reason: `local toggles update failed: ${errMsg(err)}` };
    } finally {
      if (localToggleUpdates.get(chatId) === queued) localToggleUpdates.delete(chatId);
    }
    invalidateMacroInterceptorForChat(chatId);
    await refreshBgHtml(active, chatId, userId);
    await refreshVariables(active, chatId, userId, { force: true });
    return { ok: true };
  }

  async function setLocalTogglesEnabled(chatId: string, enabled: boolean, userId: string): Promise<{ ok: boolean; reason?: string }> {
    const active = await ensureActiveCardForChat(chatId, null, userId);
    if (!active) return { ok: false, reason: 'not a Risu-imported chat' };
    return updateLocalToggles(active, chatId, userId, (current) => ({ ...current, enabled }));
  }

  async function removeLocalToggle(chatId: string, key: string, userId: string): Promise<{ ok: boolean; reason?: string }> {
    const active = await ensureActiveCardForChat(chatId, null, userId);
    if (!active) return { ok: false, reason: 'not a Risu-imported chat' };
    return updateLocalToggles(active, chatId, userId, (current) => withoutPin(current, `toggle_${key}`));
  }

  return { refreshVariables, writeLocalVariable, refreshToggleDefinitions, writeToggleValue, setLocalTogglesEnabled, removeLocalToggle };
}
