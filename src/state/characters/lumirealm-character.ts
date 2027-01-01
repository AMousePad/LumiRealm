// Writing null for the extension key stores a null and does not delete it, so readers treat null as absent.

import { isLumirealmData } from '../../payload/codec.js';
import {
  LUMIREALM_EXT_KEY,
  type AssetIndexEntry,
  type CardPromptFields,
  type LumirealmCharacterData,
  type LumirealmUserOverrides,
  type RisuPayload,
  type StoredRegexScript,
  type StoredRisuCard,
} from '../../core/payload/types.js';
import { parseScriptstateDefaults } from '../../core/pipeline/risu-payload.js';
import { readActiveOnboarding } from '../../core/onboarding.js';
import { toggleDefaults } from '../../core/toggle-syntax.js';
import { expectCharacterEdit } from './own-character-edit.js';
import { makeSafeLogger } from '../../log/safe-log.js';
import { runChatMetadataExclusive as runExclusive } from '../chat/chat-metadata-queue.js';

const logger = makeSafeLogger('lumirealm:character');
const logInfo = (msg: string): void => logger.info(msg);
const logDebug = (msg: string): void => logger.debug(msg);
const logWarn = (msg: string): void => logger.warn(msg);
const logError = (msg: string): void => logger.error(msg);

export interface CharacterDTOLike {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly personality?: string;
  readonly scenario?: string;
  readonly first_mes?: string;
  readonly mes_example?: string;
  readonly creator?: string;
  readonly creator_notes?: string;
  readonly system_prompt?: string;
  readonly post_history_instructions?: string;
  readonly tags?: readonly string[];
  readonly alternate_greetings?: readonly string[];
  readonly image_id?: string | null;
  readonly world_book_ids?: readonly string[];
  readonly extensions?: Readonly<Record<string, unknown>>;
  readonly created_at?: number;
  readonly updated_at?: number;
}

interface CharacterUpdateInput {
  readonly extensions?: Readonly<Record<string, unknown>>;

}

export interface SpindleCharactersApi {
  get(characterId: string, userId?: string): Promise<CharacterDTOLike | null>;
  update(
    characterId: string,
    input: CharacterUpdateInput,
    userId?: string,
  ): Promise<CharacterDTOLike>;
  list(
    options?: { limit?: number; offset?: number; userId?: string },
  ): Promise<{ data: readonly CharacterDTOLike[]; total: number }>;
}


export interface LumirealmFetchResult {
  readonly character: CharacterDTOLike;
  readonly data: LumirealmCharacterData | null;
  readonly risuai: Readonly<Record<string, unknown>>;
}

export async function readLumirealm(
  api: SpindleCharactersApi,
  characterId: string,
  userId: string | undefined,
): Promise<LumirealmFetchResult | null> {
  const t0 = Date.now();
  let character: CharacterDTOLike | null;
  try {
    character = await api.get(characterId, userId);
  } catch (err) {
    logError(`readLumirealm: get(${characterId}) threw — ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  if (!character) {
    logInfo(`readLumirealm: character not found id=${characterId}`);
    return null;
  }
  const ext = (character.extensions ?? {}) as Record<string, unknown>;
  const rawLumi = ext[LUMIREALM_EXT_KEY];
  const data = isLumirealmData(rawLumi) ? rawLumi : null;
  const risuai = (ext['risuai'] && typeof ext['risuai'] === 'object'
    ? (ext['risuai'] as Record<string, unknown>)
    : {}) as Readonly<Record<string, unknown>>;
  if (!data) {
    logInfo(
      `readLumirealm: not a lumirealm character id=${characterId} ` +
      `lumirealm_key=${rawLumi === null ? 'null' : typeof rawLumi} ` +
      `elapsed=${Date.now() - t0}ms`,
    );
    return { character, data: null, risuai };
  }
  const tv = (data as { translator_version?: unknown }).translator_version;
  const triggerCount = (data.payload as { triggers?: { length?: unknown } } | undefined)
    ?.triggers?.length;
  const regexCount = (data.regex_scripts as { length?: unknown } | undefined)?.length;
  const assetIdx = data.asset_index;
  const assetCount = assetIdx && typeof assetIdx === 'object'
    ? Object.keys(assetIdx).length : '?';
  logInfo(
    `readLumirealm: hit id=${characterId} translator=${typeof tv === 'string' ? tv : '?'} ` +
    `triggers=${typeof triggerCount === 'number' ? triggerCount : '?'} ` +
    `regex=${typeof regexCount === 'number' ? regexCount : '?'} ` +
    `assets=${assetCount} elapsed=${Date.now() - t0}ms`,
  );
  return { character, data, risuai };
}


export async function writeLumirealm(
  api: SpindleCharactersApi,
  characterId: string,
  data: LumirealmCharacterData,
  userId: string | undefined,
): Promise<void> {
  const t0 = Date.now();
  expectCharacterEdit(characterId);
  try {
    await api.update(
      characterId,
      { extensions: { [LUMIREALM_EXT_KEY]: { ...data, display_owner: true } } },
      userId,
    );
    logInfo(
      `writeLumirealm: ok id=${characterId} schema=${data.schema_version} ` +
      `regex=${data.regex_scripts.length} assets=${Object.keys(data.asset_index).length} ` +
      `elapsed=${Date.now() - t0}ms`,
    );
  } catch (err) {
    logError(`writeLumirealm: update(${characterId}) threw — ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
}

/** The host merges only top-level extension keys, so overlapping read-modify-writes of one character drop an edit. */
export function runCharacterExclusive<T>(characterId: string, userId: string | undefined, fn: () => Promise<T>): Promise<T> {
  return runExclusive(`character:${userId ?? ''}:${characterId}`, fn);
}

export async function updateLumirealm(
  api: SpindleCharactersApi,
  characterId: string,
  userId: string | undefined,
  mutator: (current: LumirealmCharacterData) => LumirealmCharacterData,
): Promise<LumirealmCharacterData | null> {
  return runCharacterExclusive(characterId, userId, async () => {
    const fetched = await readLumirealm(api, characterId, userId);
    if (!fetched || !fetched.data) {
      logWarn(`updateLumirealm: skipping — not a lumirealm character id=${characterId}`);
      return null;
    }
    const next = mutator(fetched.data);
    await writeLumirealm(api, characterId, next, userId);
    return next;
  });
}

export async function clearLumirealm(
  api: SpindleCharactersApi,
  characterId: string,
  userId: string | undefined,
): Promise<boolean> {
  expectCharacterEdit(characterId);
  try {
    await api.update(
      characterId,
      { extensions: { [LUMIREALM_EXT_KEY]: null } },
      userId,
    );
    logInfo(`clearLumirealm: soft-removed id=${characterId}`);
    return true;
  } catch (err) {
    logError(`clearLumirealm: update(${characterId}) threw — ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}


export interface ListLumirealmEntry {
  readonly character: CharacterDTOLike;
  readonly data: LumirealmCharacterData;
}

export async function listLumirealmCharacters(
  api: SpindleCharactersApi,
  userId: string | undefined,
  opts?: { limit?: number; paginate?: boolean },
): Promise<readonly ListLumirealmEntry[]> {
  const limit = Math.min(200, Math.max(1, opts?.limit ?? 200));
  const paginate = opts?.paginate ?? false;
  const out: ListLumirealmEntry[] = [];
  let offset = 0;
  let pages = 0;
  const t0 = Date.now();
  while (true) {
    pages += 1;
    let page: { data: readonly CharacterDTOLike[]; total: number };
    try {
      page = await api.list({ limit, offset, ...(userId === undefined ? {} : { userId }) });
    } catch (err) {
      logError(`listLumirealmCharacters: list({ limit:${limit}, offset:${offset} }) threw — ${err instanceof Error ? err.message : String(err)}`);
      // Image cleanup and migrations treat a missing character as deleted, so a partial list must not look complete.
      throw err;
    }
    for (const character of page.data) {
      const ext = (character.extensions ?? {}) as Record<string, unknown>;
      const raw = ext[LUMIREALM_EXT_KEY];
      if (!isLumirealmData(raw)) continue;
      out.push({ character, data: raw });
    }
    if (!paginate) break;
    if (page.data.length < limit) break;
    offset += limit;
    if (pages >= 50) {
      logWarn(`listLumirealmCharacters: paginate cap hit at offset=${offset} — bailing`);
      break;
    }
  }
  logDebug(
    `listLumirealmCharacters: hits=${out.length} pages=${pages} ` +
    `elapsed=${Date.now() - t0}ms`,
  );
  return out;
}

const SYNTHETIC_RISU_SPEC_VERSION = '' as const;

interface RisuaiBlob {
  readonly backgroundHTML?: unknown;
  readonly utilityBot?: unknown;
  readonly defaultVariables?: unknown;
  readonly emotions?: unknown;
  readonly [k: string]: unknown;
}

export function readCharacterToggleDsl(
  data: LumirealmCharacterData,
  risuai: Readonly<Record<string, unknown>>,
): string {
  const sourceDsl = readSourceRisuai(data)?.['toggles'];
  if (typeof sourceDsl === 'string') return sourceDsl;

  const storedDsl = risuai['toggles'];
  return typeof storedDsl === 'string' ? storedDsl : '';
}

export interface AttachedModuleForRuntime {
  readonly id: string;
  readonly attachment_handles?: readonly string[] | undefined;
  readonly triggers: readonly unknown[];
  readonly lua_scripts: readonly string[];
  readonly at_actions?: readonly unknown[];
  readonly lorebook: readonly unknown[];
  readonly asset_index: Readonly<Record<string, AssetIndexEntry>>;
  readonly low_level_access: boolean;
  readonly custom_module_toggle?: string | undefined;
  readonly display_name?: string | undefined;
  readonly background_embedding?: string | undefined;
  readonly namespace?: string | undefined;
}

export function mergeAttachedModulesIntoPayload(
  basePayload: RisuPayload,
  baseAssetIndex: Readonly<Record<string, AssetIndexEntry>>,
  modules: readonly AttachedModuleForRuntime[],
  installedRegexIdsByModule: Readonly<
    Record<string, readonly string[]>
  > = {},
): {
  triggers: readonly unknown[];
  lua_scripts: readonly string[];
  at_actions: readonly unknown[];
  asset_index: Readonly<Record<string, AssetIndexEntry>>;
  requires: RisuPayload['requires'];
  module_background_embedding: string;
  modules_by_namespace: Readonly<Record<string, readonly string[]>>;
} {
  if (modules.length === 0) {
    return {
      triggers: basePayload.triggers,
      lua_scripts: basePayload.lua_scripts,
      at_actions: basePayload.at_actions,
      asset_index: baseAssetIndex,
      requires: basePayload.requires,
      module_background_embedding: '',
      modules_by_namespace: {},
    };
  }
  const triggers = [...basePayload.triggers];
  const lua_scripts = [...basePayload.lua_scripts];
  const atActions = [...basePayload.at_actions];
  const moduleAssets: Record<string, AssetIndexEntry> = {};
  const modulesByNamespace: Record<string, string[]> = {};
  let bgEmbed = '';
  for (const m of modules) {
    for (const [name, entry] of Object.entries(m.asset_index)) {
      moduleAssets[name] = entry;
    }
    const nsKey = (typeof m.namespace === 'string' && m.namespace.length > 0) ? m.namespace : m.id;
    const assetNames = Object.keys(m.asset_index);
    if (modulesByNamespace[nsKey]) {
      modulesByNamespace[nsKey].push(...assetNames);
    } else {
      modulesByNamespace[nsKey] = [...assetNames];
    }
    if (nsKey !== m.id && !modulesByNamespace[m.id]) {
      modulesByNamespace[m.id] = [...assetNames];
    }
    for (let i = 0; i < m.triggers.length; i++) {
      const trig = m.triggers[i];
      if (trig && typeof trig === 'object') {
        const source = trig as Record<string, unknown>;
        triggers.push(source.lowLevelAccess === m.low_level_access
          ? trig : { ...source, lowLevelAccess: m.low_level_access });
      } else {
        triggers.push(trig);
      }
      lua_scripts.push(m.lua_scripts[i] ?? '');
    }
    const installedIds = [
      m.id,
      ...(m.attachment_handles ?? []),
    ].map((key) => installedRegexIdsByModule[key])
      .find((ids): ids is readonly string[] => Array.isArray(ids));
    for (const rawAction of m.at_actions ?? []) {
      if (!rawAction || typeof rawAction !== 'object') {
        atActions.push(rawAction);
        continue;
      }
      const action = rawAction as Record<string, unknown>;
      const rowIndex = action.sourceRowIndex;
      const liveScriptId =
        typeof rowIndex === 'number' && Number.isInteger(rowIndex)
          ? installedIds?.[rowIndex]
          : undefined;
      atActions.push(
        typeof liveScriptId === 'string' && liveScriptId.length > 0
          ? { ...action, liveScriptId }
          : action,
      );
    }
    if (typeof m.background_embedding === 'string' && m.background_embedding.length > 0) {
      bgEmbed += '\n' + m.background_embedding + '\n';
    }
  }
  const finalAssetIndex: Record<string, AssetIndexEntry> = {
    ...moduleAssets,
    ...baseAssetIndex,
  };
  const folded: RisuPayload['requires'] = {
    lua:
      basePayload.requires.lua
      || modules.some((m) => m.triggers.length > 0 && m.lua_scripts.some((s) => s.length > 0)),
    lowLevelAccess:
      basePayload.requires.lowLevelAccess || modules.some((m) => m.low_level_access),
    hostFeatures: basePayload.requires.hostFeatures,
  };
  return {
    triggers,
    lua_scripts,
    at_actions: atActions,
    asset_index: finalAssetIndex,
    requires: folded,
    module_background_embedding: bgEmbed,
    modules_by_namespace: modulesByNamespace,
  };
}

function objectRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

export function readSourceRisuai(data: LumirealmCharacterData): Readonly<Record<string, unknown>> | null {
  const card = objectRecord(data.source?.card);
  const cardData = objectRecord(card?.['data']) ?? card;
  return objectRecord(objectRecord(cardData?.['extensions'])?.['risuai']);
}

const text = (value: unknown): string => typeof value === 'string' ? value : '';

function readCardPromptFields(
  data: LumirealmCharacterData,
  risuai: RisuaiBlob,
  extensions: Readonly<Record<string, unknown>>,
): CardPromptFields {
  const field = (key: string): unknown => risuai[key] ?? readSourceRisuai(data)?.[key];
  const depthPrompt = objectRecord(extensions['depth_prompt']);
  const images = objectRecord(field('newGenData'));
  const viewInstruction = field('inlayViewScreen') !== true ? ''
    : field('viewScreen') === 'emotion'
      ? text(images?.['emotionInstructions']).replaceAll('{{slot}}', Object.keys(data.emotion_index).join(', '))
      : field('viewScreen') === 'imggen' ? text(images?.['instructions']) : '';
  // A name the user set in the host wins over the nickname of the card.
  const nickname = text(extensions['alternate_character_name']).trim() ? '' : text(extensions['nickname']);
  return {
    ...(nickname ? { nickname } : {}),
    ...(text(depthPrompt?.['prompt']) ? { depthPrompt: { prompt: text(depthPrompt!['prompt']), depth: Math.trunc(Number(depthPrompt!['depth'])) || 0 } } : {}),
    ...(field('prebuiltAssetCommand') ? { prebuiltAssetCommand: true } : {}),
    ...(viewInstruction ? { viewInstruction } : {}),
  };
}

export function buildSyntheticStoredCard(
  characterId: string,
  data: LumirealmCharacterData,
  risuai: RisuaiBlob,
  attachedModules: readonly AttachedModuleForRuntime[] = [],
  extensions: Readonly<Record<string, unknown>> = {},
): StoredRisuCard {
  const lumiDefaults = data.payload.scriptstate_defaults;
  const cardDefaults = lumiDefaults && Object.keys(lumiDefaults).length > 0
    ? lumiDefaults
    : parseScriptstateDefaults(
        typeof risuai.defaultVariables === 'string' ? risuai.defaultVariables : null,
      );
  const masterText = data.user_overrides.default_variables_text;
  const mergedDefaults: Record<string, string> = typeof masterText === 'string'
    ? parseScriptstateDefaults(masterText)
    : { ...cardDefaults, ...(data.user_overrides.default_variables_overrides ?? {}) };

  const lumiUtilityBot = data.payload.utility_bot;
  const cardUtilityBot = typeof lumiUtilityBot === 'boolean'
    ? lumiUtilityBot
    : (typeof risuai.utilityBot === 'boolean' ? risuai.utilityBot : false);
  const utilityBot = data.user_overrides.utility_bot_override ?? cardUtilityBot;

  const lumiBg = data.payload.background_html;
  const backgroundHtml =
    typeof lumiBg === 'string' && lumiBg.length > 0
      ? lumiBg
      : data.payload.background_html_source !== '' && typeof risuai.backgroundHTML === 'string' && risuai.backgroundHTML.length > 0
        ? risuai.backgroundHTML
        : null;

  const baseRequires = data.payload.requires;
  const baseTrigCount = data.payload.triggers.length;
  const baseLuaCount = data.payload.lua_scripts.length;
  const merged = mergeAttachedModulesIntoPayload(
    {
      triggers: data.payload.triggers,
      lua_scripts: data.payload.lua_scripts,
      at_actions: data.payload.at_actions,
      background_html: backgroundHtml,
      virtualscript: null,
      utility_bot: utilityBot,
      scriptstate_defaults: mergedDefaults,
      additional_assets: [],
      emotion_images: [],
      extra: {},
      translator_version: data.translator_version,
      risu_spec_version: SYNTHETIC_RISU_SPEC_VERSION,
      requires: baseRequires,
    },
    data.asset_index,
    attachedModules,
    data.user_overrides.attached_module_regex_script_ids ?? {},
  );

  const risuPayload: RisuPayload = {
    triggers: merged.triggers,
    lua_scripts: merged.lua_scripts,
    at_actions: merged.at_actions,
    background_html: backgroundHtml,
    ...(merged.module_background_embedding.length > 0
      ? { module_background_embedding: merged.module_background_embedding }
      : {}),
    virtualscript: null,
    utility_bot: utilityBot,
    scriptstate_defaults: mergedDefaults,
    additional_assets: [],
    emotion_images: [],
    extra: {
      ...(attachedModules.length > 0
        ? {
            attached_modules: attachedModules.map((m) => m.id),
            runtime_module_library_order: attachedModules.map((m) => m.id),
            base_trigger_count: baseTrigCount,
            base_lua_count: baseLuaCount,
            modules_by_namespace: merged.modules_by_namespace,
            runtime_module_lorebooks: Object.fromEntries(
              attachedModules.map((m) => [m.id, m.lorebook]),
            ),
            runtime_module_identities: Object.fromEntries(
              attachedModules.map((m) => {
                const persistedHandles = [
                  ...new Set(
                    (m.attachment_handles ?? [m.id])
                      .filter((value) => value.length > 0),
                  ),
                ];
                const aliases =
                  typeof m.namespace === 'string' && m.namespace.length > 0
                    ? [m.namespace]
                    : [];
                return [
                  m.id,
                  {
                    persisted_handles: persistedHandles,
                    aliases,
                  },
                ];
              }),
            ),
          }
        : {}),
    },
    translator_version: data.translator_version,
    risu_spec_version: SYNTHETIC_RISU_SPEC_VERSION,
    requires: merged.requires,
    ...(data.payload.untranslated ? { untranslated: data.payload.untranslated } : {}),
  };

  const toggles = toggleDefaults([
    ...attachedModules.map((m) => m.custom_module_toggle ?? ''),
    readCharacterToggleDsl(data, risuai),
  ].join('\n'));
  const promptFields = readCardPromptFields(data, risuai, extensions);
  const onboarding = readActiveOnboarding(readSourceRisuai(data)?.['onboarding'] ?? risuai['onboarding']);

  return {
    schema_version: 1,
    character_id: characterId,
    stored_at: data.imported_at,
    extension_version: data.extension_version,
    risuPayload,
    asset_index: merged.asset_index as Record<string, AssetIndexEntry>,
    emotion_index: data.emotion_index as Record<string, AssetIndexEntry>,
    ...(data.regex_scripts.length > 0
      ? { regex_scripts: data.regex_scripts as readonly StoredRegexScript[] }
      : {}),
    ...(onboarding ? { onboarding } : {}),
    ...(Object.keys(toggles).length > 0 ? { toggle_defaults: toggles } : {}),
    ...(Object.keys(promptFields).length > 0 ? { prompt_fields: promptFields } : {}),
  };
}

export function mergeUserOverrides(
  base: LumirealmUserOverrides,
  patch: Readonly<{
    [K in keyof LumirealmUserOverrides]?:
      | LumirealmUserOverrides[K]
      | null
      | undefined;
  }>,
): LumirealmUserOverrides {
  const out: { -readonly [K in keyof LumirealmUserOverrides]?: LumirealmUserOverrides[K] } = {
    ...base,
  };
  for (const k of Object.keys(patch) as (keyof LumirealmUserOverrides)[]) {
    const v = patch[k];
    if (v === null) {
      delete out[k];
      continue;
    }
    if (v === undefined) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

export type ModuleTrackingPatch = {
  attached_module_ids?: readonly string[];
  attached_module_world_books?: Readonly<Record<string, string>> | null;
  attached_module_regex_script_ids?: Readonly<Record<string, readonly string[]>> | null;
};

// The override merge drops null keys, so an empty map must become null or it stays in the envelope.
export function buildAttachModulePatch(
  current: LumirealmUserOverrides,
  moduleId: string,
  worldBookId: string | null,
): ModuleTrackingPatch {
  const ids = current.attached_module_ids ?? [];
  const wb: Record<string, string> = { ...(current.attached_module_world_books ?? {}) };
  if (worldBookId) wb[moduleId] = worldBookId;
  return {
    attached_module_ids: [...ids, moduleId],
    attached_module_world_books: Object.keys(wb).length > 0 ? wb : null,
  };
}

export function buildDetachModulesPatch(
  current: LumirealmUserOverrides,
  moduleIds: readonly string[],
): ModuleTrackingPatch {
  const idsSet = new Set(moduleIds);
  const nextIds = (current.attached_module_ids ?? []).filter((id) => !idsSet.has(id));
  const wb: Record<string, string> = { ...(current.attached_module_world_books ?? {}) };
  const rx: Record<string, readonly string[]> = { ...(current.attached_module_regex_script_ids ?? {}) };
  for (const id of moduleIds) {
    delete wb[id];
    delete rx[id];
  }
  return {
    attached_module_ids: nextIds,
    attached_module_world_books: Object.keys(wb).length > 0 ? wb : null,
    attached_module_regex_script_ids: Object.keys(rx).length > 0 ? rx : null,
  };
}
