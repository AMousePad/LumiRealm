declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import { createActiveChat, setChatStyleMode } from './backend/active-chat.js';
import { createBridge } from './backend/bridge.js';
import { listCards, pushCards, TRANSLATE_TARGET_LANG } from './backend/cards.js';
import { dumpPayload, extractIds, makeUserScoped } from './backend/events.js';
import { listCharacterRegexRows, listWorldBookEntries, readCharacterForExport } from './backend/export-sources.js';
import { createGlobalModules } from './backend/global-modules.js';
import { log, logUid } from './backend/log.js';
import { refreshMessagesCache } from './backend/messages-refresh.js';
import { emitOperationProgress, send, sendMissingPermissions, toastFor } from './backend/messaging.js';
import { generatePresetLabels } from './backend/preset-labels.js';
import { installProcessGuards } from './backend/process-guards.js';
import {
  characterJournal,
  characterStore,
  charactersApi,
  journalStorage,
  moduleJournal,
  moduleStore,
  userStorage,
} from './backend/stores.js';
import { deleteUpload, getUpload, readUploadChunk } from './backend/uploads.js';
import { makeCaptureUserId } from './boot/capture-user.js';
import { createImportCardOrchestrator } from './boot/import-card.js';
import {
  makeMaybeFinalizeImport,
  makeNudgeGc,
  makeRefreshPersonaImage,
  makeSeedAuthorsNoteFromDepthPrompt,
} from './boot/misc.js';
import { createApplySvgRasterIndex } from './boot/svg-raster-apply.js';
import { decodeModuleCharx } from './core/charx/index.js';
import { mapLoreBook } from './core/mappers/lorebook.js';
import { mapRegex } from './core/mappers/regex.js';
import { translatePresetLabels } from './core/preset/preset-labels.js';
import { decodeRisum } from './core/risum/index.js';
import { openRisumUpload } from './core/risum/upload-reader.js';
import { risuModuleSchema } from './core/schemas/module.js';
import { createLifecycleEventHandlers } from './events/lifecycle.js';
import { buildStagedArchive } from './export/staged-archive.js';
import { createFrontendLuaBackend, type FrontendLuaHostContract } from './frontend-lua/backend.js';
import { applyAssetMutation, type AssetsHandlerDeps } from './handlers/assets.js';
import type { PendingImportCompletion } from './handlers/import.js';
import { createHandlerRegistry } from './handlers/registry.js';
import type { Handler, HandlerCallCtx } from './handlers/types.js';
import { createHostServices } from './host-services/backend.js';
import { createLumiInterceptors } from './interceptors/lumi-hooks.js';
import { createPromptRegexRunnerClient } from './interceptors/prompt-regex-runner-client.js';
import { resolveAlertDismissal } from './interpreter/alert-bridge.js';
import { clearActiveAssetIndexes, setActiveAssetIndexes } from './interpreter/asset-cache.js';
import { clearActiveScriptstateDefaults, setActiveScriptstateDefaults } from './interpreter/defaults-cache.js';
import { GENERATION_ENDED_BINDINGS, type ActiveCard } from './interpreter/dispatch.js';
import { prepareTriggers, type CompiledTriggerEntry } from './interpreter/dispatcher.js';
import { clearVarOverlay } from './interpreter/evaluator/context.js';
import { clearActiveCharacterImage, imageUrlFromId, setActiveCharacterImage } from './interpreter/image-cache.js';
import { invalidateListenEditPreload } from './interpreter/listenedit-preload.js';
import { invalidateCachedMessages } from './interpreter/messages-cache.js';
import { resolvePickResolution } from './interpreter/pick-bridge.js';
import { setScreenDims } from './interpreter/screen-dims-cache.js';
import { invalidateToggleMacroCache, registerSpindleMacros } from './interpreter/spindle-macros.js';
import { isLogThreshold, loadPersistedLogState, logStore, persistLogState } from './log/store.js';
import { isLogTransportNoise } from './log/transport.js';
import { CURRENT_CHARACTER_SCHEMA_VERSION } from './migrations/character.js';
import { awaitRegexDelete } from './migrations/install-coordinator.js';
import { createMassMigrationsRunner } from './migrations/mass.js';
import { CURRENT_MODULE_SCHEMA_VERSION } from './migrations/module.js';
import { createMigrationsRunner } from './migrations/runner.js';
import { preValidateRequires, RisuCompatVersionError } from './payload/codec.js';
import { guessMimeType, sniffImageMime } from './payload/image-mime.js';
import { parseDirectLorebook } from './payload/lorebook-direct-import.js';
import { parseDirectRegex } from './payload/regex-direct-import.js';
import { isRealmFrontendMessage, setupRealmBackend } from './realm/backend.js';
import { createActiveCardLoader } from './state/characters/active-card.js';
import { retranslateCharacterFromCurrentSource } from './state/characters/character-retranslate.js';
import { recompileDerivedPayload } from './state/characters/derived-payload.js';
import {
  buildDetachModulesPatch,
  buildSyntheticStoredCard,
  mergeUserOverrides,
  updateLumirealm,
} from './state/characters/lumirealm-character.js';
import { consumeOwnCharacterEdit, expectCharacterEdit } from './state/characters/own-character-edit.js';
import { invalidateMacroInterceptorForChat } from './state/chat/macro-interceptor-cache.js';
import { createMessageVarPass } from './state/chat/message-var-pass.js';
import { consumeOwnChatChange } from './state/chat/own-chat-change.js';
import { createReadonlyResolver } from './state/chat/readonly-resolver.js';
import { consumeIfOurWrite } from './state/chat/recent-writes.js';
import { createTriggerDispatcher } from './state/chat/trigger-dispatch.js';
import { createBgHtmlRefresher } from './state/display/bg-html.js';
import { createDisplayDelivery } from './state/display/display-delivery.js';
import { clearImageJournal, readImageJournalFile } from './state/images/image-journal.js';
import { invalidateLocalLore } from './state/lorebook/local-lore.js';
import {
  clearActiveLorebook,
  getActiveLorebookByCharacter,
  hasActiveLorebookForCharacter,
  setActiveLorebook,
} from './state/lorebook/lorebook-cache.js';
import { fetchLorebookForCharacter } from './state/lorebook/lorebook-fetch.js';
import { createLorebookImporter } from './state/lorebook/lorebook-import.js';
import { createWorldBookOps } from './state/lorebook/world-book-ops.js';
import { buildLiveImageIdSet } from './state/maintenance/orphan-detect.js';
import { createOrphanDetectBuilders } from './state/maintenance/orphan-detect-builders.js';
import { createOrphanOrchestrator } from './state/maintenance/orphan-orchestrator.js';
import { createRepairOrchestrator } from './state/maintenance/repair-orchestrator.js';
import { buildRepairTargetSummary } from './state/maintenance/repair-targets.js';
import { createCharacterModuleAttach } from './state/modules/character-module-attach.js';
import { setGlobalModuleIdsCache } from './state/modules/global-modules-cache.js';
import { modulesByNamespaceFromCard } from './state/modules/module-namespaces.js';
import { createModulePushes } from './state/modules/module-pushes.js';
import { createModuleUploader } from './state/modules/module-upload.js';
import { pairModuleAssetsForUpload } from './state/modules/modules-store.js';
import { installCurrentCharacterRegexScripts } from './state/regex/character-regex-install.js';
import { applyActivePreset } from './state/regex/preset-regex-activation.js';
import { createRegexImporter } from './state/regex/regex-import.js';
import { createConsentApi, makeDeleteCardByChar } from './state/settings/consent-modals.js';
import {
  getMissingPermissions,
  initPermissions,
  PERMISSION_PURPOSE,
  subscribeToMissingChanges,
} from './state/settings/permissions.js';
import { createSettingsService } from './state/settings/settings-service.js';
import { normalizeSettingsPatch } from './state/settings/settings-store.js';
import { ToggleStateStore } from './state/variables/toggle-state.js';
import { VariableStateStore } from './state/variables/variables-state.js';
import { createVariablesTogglesService } from './state/variables/variables-toggles.js';
import { createAssetTriggerMutate } from './state/viewer/asset-trigger-mutate.js';
import { createViewerAssembly } from './state/viewer/viewer-assembly.js';
import { pushViewerData, type ViewerPushDeps } from './state/viewer/viewer-push.js';
import type { FrontendToBackend } from './types/messages.js';
import { errMsg } from './util/coerce.js';
import { readHostBuildReport, readRuntimeVersionInfo, type LumiverseBuildInfo } from './util/version-check.js';

if (!spindle.host?.capabilities['account-scoped-rpc-pool-v1']) throw new Error('LumiRealm requires account-scoped Shared RPC. Update Lumiverse.');
const runtimeVersionInfo = readRuntimeVersionInfo(spindle);
const EXTENSION_VERSION = runtimeVersionInfo.extensionVersion;

log.info(`backend boot: version=${EXTENSION_VERSION} features=[lorebook-cache,worldbook-events]`);

// ---- Shared state ----

// Users already bootstrapped by `captureUserId`, so the settings preload runs once per session.
const capturedUserIds = new Set<string>();
const activeCardByChat = new Map<string, ActiveCard>();
// Lets a page refresh (SETTINGS_UPDATED dedup'd on the same value) repaint bg-html.
const lastActiveChatByUser = new Map<string, string>();
// characterIds are Lumi-wide unique UUIDs, so these maps need no owner stamp.
const compiledByCharacter = new Map<string, readonly CompiledTriggerEntry[]>();
const worldBookIdsByCharacter = new Map<string, readonly string[]>();
// Last bg-html signature, dedupes the SETTINGS_UPDATED + CHAT_CHANGED + GENERATION_* fan-out on chat-open.
const lastSentBgHtmlByChat = new Map<string, string>();
const pendingImportCompletions = new Map<string, PendingImportCompletion>();
const translatorMigrationChecked = new Set<string>();
// Module attach/detach and drawer mutations gate on this so the repair's
// snapshot-then-write loop cannot silently lose user_overrides.
const repairInFlightByUser = new Set<string>();
// Cleanup refuses to run while non-zero, so an in-flight upload's
// not-yet-journaled ids cannot be deleted as orphans.
let assetUploadsInFlight = 0;
const assetUploadsInFlightRef = { get current() { return assetUploadsInFlight; } };
const variableState = new VariableStateStore();
const toggleState = new ToggleStateStore();

async function withAssetUpload<T>(operation: () => Promise<T>): Promise<T> {
  assetUploadsInFlight++;
  try {
    return await operation();
  } finally {
    assetUploadsInFlight--;
  }
}

/** Returns true and tells the user when a repair is running, so the caller bails. */
function blockedByRepair(userId: string | undefined, messageType: string): boolean {
  if (userId === undefined) return false;
  if (!repairInFlightByUser.has(userId)) return false;
  log.info(`${messageType}: blocked by in-flight repair for user=${userId}`);
  toastFor(userId, 'warning', 'A repair is in progress. Try again once it finishes.', { title: 'lumirealm' });
  return true;
}

// ---- Permissions, LumiAgent bridge and process guards ----

void initPermissions(log);

subscribeToMissingChanges((missing) => {
  for (const userId of capturedUserIds) {
    try {
      sendMissingPermissions(missing, userId);
    } catch (err) {
      log.warn(`permissions.changed: sendToFrontend failed userId=${userId}: ${errMsg(err)}`);
    }
  }
  if (missing.length > 0) {
    log.warn(`permissions.changed: broadcast notify_missing_permissions to ${capturedUserIds.size} user(s) missing=[${missing.join(',')}]`);
  } else {
    log.info(`permissions.changed: all required perms granted, broadcast empty set to ${capturedUserIds.size} user(s) to auto-dismiss`);
  }
});

// The services below form construction cycles (loading a card runs migrations,
// which invalidate loaded cards). Arrow wrappers around a later const defer it.
const bridge = createBridge({
  charactersAttachedTo: (moduleId, userId) => charactersAttachedTo(moduleId, userId),
  invalidateActiveForCharacter: (characterId, userId) => invalidateActiveForCharacter(characterId, userId),
  pushCharacterViewer: (characterId, context, userId) =>
    pushViewerData({ source: { kind: 'character', characterId }, context, userId }, viewerPushDeps),
  mutations: {
    mutateAssetIndex: (msg, userId) => applyAssetMutation(msg as never, userId, assetsHandlerDeps),
    attachModuleToCharacter: (cid, mid, uid) => attachModuleToCharacter(cid, mid, uid),
    detachModuleFromCharacter: (cid, mid, uid) => detachModuleFromCharacter(cid, mid, uid),
    writeToggleValue: (cid, key, val, uid) => writeToggleValue(cid, key, val, uid),
    writeLocalVariable: (cid, key, val, uid) => writeLocalVariable(cid, key, val, uid),
  },
});
const userScoped = makeUserScoped(bridge.activate);

installProcessGuards();

// ---- Settings and consent ----

const {
  getSettingsForUser,
  getCachedSettingsSync,
  applySettingsPatch,
  listConnectionsForUser,
} = createSettingsService({
  userStorage,
  listConnections: (userId) => spindle.connections.list(userId),
  send,
  log,
  errMsg,
});
const getSkipAssetThumbnails = async (uid: string): Promise<boolean> =>
  (await getSettingsForUser(uid)).skipAssetThumbnails;

const { requestConsent, pendingConsents } = createConsentApi({ send, log });

const logStateLoadedFor = new Set<string>();
async function ensureLogStateLoaded(userId: string): Promise<void> {
  if (logStateLoadedFor.has(userId)) return;
  await loadPersistedLogState(userStorage(), userId);
  logStateLoadedFor.add(userId);
}

const promptRegexRunnerClient = createPromptRegexRunnerClient({ log, errMsg });
const { sendSetActiveChat, dropPromptRegexOwnershipForChat, isPromptRegexOwnedChat } = createActiveChat({
  warmUpPromptRegexRunner: promptRegexRunnerClient.warmUp,
});

// ---- Image journals and orphan cleanup ----

const {
  buildOrphanDetectDeps,
  buildOrphanDetectDepsExcluding,
  backfillImageJournalIfMissing,
  deleteImageIds,
} = createOrphanDetectBuilders({
  journalStorage,
  listLumirealmCharacters: async (userId) => (await characterStore.list(userId)).map((e) => ({
    character: { id: e.character.id, image_id: e.character.image_id ?? null },
    data: e.data,
  })),
  listModuleStore: moduleStore.list,
  readModuleEnvelope: moduleStore.read,
  log,
  errMsg,
});

const {
  scanOrphanedImages,
  listStaleModuleRegexIds,
  listStaleCharRegexIds,
  clearDeadJournals,
  scanRepairTargets,
} = createOrphanOrchestrator({
  imagesApi: spindle.images,
  regexApi: spindle.regex_scripts,
  listLumirealmCharacterIds: async (userId) =>
    (await characterStore.list(userId)).filter((e) => e.data !== null).map((e) => e.character.id),
  listModuleIds: async (userId) => (await moduleStore.list(userId)).map((m) => m.id),
  characterExists: async (userId, id) => {
    try {
      return (await spindle.characters.get(id, userId)) !== null;
    } catch {
      return false;
    }
  },
  moduleExists: async (userId, id) => {
    try {
      return (await moduleStore.read(userId, id)) !== null;
    } catch {
      return false;
    }
  },
  listImageJournalCharacterIds: characterJournal.list,
  readImageJournalFile: characterJournal.read,
  listModuleImageJournalIds: moduleJournal.list,
  readModuleImageJournalFile: moduleJournal.read,
  clearImageJournal: characterJournal.clear,
  clearModuleImageJournal: moduleJournal.clear,
  buildOrphanDetectDeps,
  countCharacterRepair: async (userId) =>
    buildRepairTargetSummary(await characterStore.list(userId), await moduleStore.list(userId)),
  log,
  errMsg,
});

const deleteRepairRegexRows = async (userId: string, ids: readonly string[]): Promise<number> => {
  if (ids.length === 0) return 0;
  const result = await awaitRegexDelete(userId, (requestId) => {
    send({ type: 'delete_repair_regex_rows', requestId, ids }, userId);
  });
  if (!result.ok) throw new Error('frontend regex cleanup did not complete');
  return result.deleted;
};

// ---- User bootstrap and card import ----

const { captureUserId, markFrontendReady } = makeCaptureUserId({
  capturedUserIds,
  getSettingsForUser,
  seedGlobalModules: async (uid) => {
    setGlobalModuleIdsCache(uid, await moduleStore.readGlobalIds(uid));
  },
  runMassModuleMigrationIfNeeded: (uid) => massMigrations.runMassModuleMigrationIfNeeded(uid),
  runMassCharacterMigrationIfNeeded: (uid) => massMigrations.runMassCharacterMigrationIfNeeded(uid),
  runRetiredMacroMigrationIfNeeded: (uid) => massMigrations.runRetiredMacroMigrationIfNeeded(uid),
  runVarScopeMigrationIfNeeded: (uid) => massMigrations.runVarScopeMigrationIfNeeded(uid),
  notifyMissingPermsForUser: (userId) => {
    try {
      sendMissingPermissions(getMissingPermissions(), userId);
    } catch (err) {
      log.warn(`captureUserId.notify: sendToFrontend failed userId=${userId}: ${errMsg(err)}`);
    }
  },
  log,
  errMsg,
});

const nudgeGc = makeNudgeGc(log, errMsg);
const refreshPersonaImage = makeRefreshPersonaImage({ log, errMsg });
const seedAuthorsNoteFromDepthPrompt = makeSeedAuthorsNoteFromDepthPrompt({ log, errMsg });
const maybeFinalizeImport = makeMaybeFinalizeImport({
  pendingImportCompletions,
  send,
  listCards,
  pushCards,
  log,
  errMsg,
});

const { importCardFromBytes, importPreparedCard } = createImportCardOrchestrator({
  extensionVersion: EXTENSION_VERSION,
  userStorage,
  requestConsent,
  worldBookIdsByCharacter,
  pendingImportCompletions,
  enterAssetUpload: () => { assetUploadsInFlight++; },
  exitAssetUpload: () => { assetUploadsInFlight--; },
  getSkipAssetThumbnails,
  nudgeGc,
  refreshRisuAssetMap: (charId, userId) => refreshRisuAssetMap(charId, userId),
  send,
  listCards,
  pushCards,
  toastFor,
  log,
  errMsg,
});

const deleteCardByChar = makeDeleteCardByChar({
  clearLumirealm: characterStore.clear,
  activeCardByChat,
  compiledByCharacter,
  variableState,
  toggleState,
  listCards,
  pushCards,
  onActiveChatEvicted: dropPromptRegexOwnershipForChat,
  log,
});

// ---- Active card, display and variables ----

const { ensureActiveCardForChat, invalidatePending } = createActiveCardLoader({
  extensionVersion: EXTENSION_VERSION,
  currentCharacterSchemaVersion: CURRENT_CHARACTER_SCHEMA_VERSION,
  activeCardByChat,
  worldBookIdsByCharacter,
  translatorMigrationChecked,
  repairInFlightByUser,
  getMissingPermissions,
  readLumirealm: characterStore.read,
  preValidateRequires,
  buildVersionError: (missing) => new RisuCompatVersionError(missing, EXTENSION_VERSION),
  loadAttachedModulesForRuntime: (userId, ids) => loadAttachedModulesForRuntime(userId, ids),
  buildSyntheticStoredCard,
  setActiveAssetIndexes,
  setActiveScriptstateDefaults,
  setActiveLorebook,
  fetchLorebookForCharacter: (worldBookIds, userId) => fetchLorebookForCharacter(worldBookIds, userId),
  hasActiveLorebookForCharacter,
  getActiveLorebookByCharacter,
  setActiveCharacterImage: (chatId, url) => setActiveCharacterImage(chatId, url ?? ''),
  imageUrlFromId,
  backfillImageJournalIfMissing,
  refreshPersonaImage,
  seedAuthorsNoteFromDepthPrompt,
  runCharacterMigration: (charId, charName, userId, env, opts) =>
    runCharacterMigration(charId, charName, userId, env, opts),
  toastFor,
  log,
  errMsg,
});

const readonlyResolver = createReadonlyResolver({
  activeCardByChat,
  getCachedSettingsSync,
  modulesByNamespaceFromCard,
  log,
  errMsg,
});
const resolveReadonly = readonlyResolver.resolve;

const { refresh: refreshBgHtml } = createBgHtmlRefresher({ resolveReadonly, lastSentBgHtmlByChat, send, log });

const applySvgRasterIndex = createApplySvgRasterIndex({
  updateLumirealm: characterStore.update,
  send,
  appendImageIdsToJournal: characterJournal.append,
  activeCardByChat,
  ensureActiveCardForChat,
  invalidateMacroInterceptorForChat,
  onActiveChatEvicted: dropPromptRegexOwnershipForChat,
  refreshBgHtml,
  log,
  errMsg,
});

const displayDelivery = createDisplayDelivery({
  reactivate: (chatId, userId) => ensureActiveCardForChat(chatId, null, userId),
  activeCards: activeCardByChat,
  send,
  debugEnabled: () => logStore.shouldEmit('debug', logUid()),
  debug: log.debug,
  modulesByNamespaceFromCard,
  legacyMediaFindings: (uid) => getCachedSettingsSync(uid).legacyMediaFindings,
  getCompiledLibraries: (active) => {
    const id = active.card.character_id;
    let compiled = compiledByCharacter.get(id);
    if (!compiled) {
      compiled = prepareTriggers(active.card.risuPayload, id);
      compiledByCharacter.set(id, compiled);
    }
    return compiled.filter((entry) => entry.type === 'library');
  },
});

const {
  refreshVariables,
  writeLocalVariable,
  refreshToggleDefinitions,
  writeToggleValue,
  setLocalTogglesEnabled,
  removeLocalToggle,
} = createVariablesTogglesService({
  visibleChatForUser: (userId) => lastActiveChatByUser.get(userId),
  invalidateUserToggleReaders: (userId) => {
    invalidateToggleMacroCache(userId);
    for (const [chatId, active] of activeCardByChat) {
      if (active.ownerUserId !== userId) continue;
      invalidateMacroInterceptorForChat(chatId);
      invalidateListenEditPreload(chatId);
    }
  },
  translateLang: TRANSLATE_TARGET_LANG,
  variableState,
  toggleState,
  readLumirealm: characterStore.read,
  readAttachedModuleEnvelopes: (userId, ids) => readAttachedModuleEnvelopes(userId, ids),
  ensureActiveCardForChat,
  refreshBgHtml,
  send,
  pushDisplaySnapshot: (active, chatId, userId, _vars, opts) => {
    void displayDelivery.push(active, chatId, userId, opts)
      .catch((err) => log.warn(`Display update failed: ${errMsg(err)}`));
  },
  log,
  errMsg,
});

// ---- Lua execution, interceptors and macros ----

const frontendLua = createFrontendLuaBackend(spindle as typeof spindle & FrontendLuaHostContract, async (chatId, characterId, userId) => {
  const active = await ensureActiveCardForChat(chatId, characterId, userId);
  if (!active) throw new Error('The chat has no active Risu runtime');
  const snapshot = await displayDelivery.full(chatId, characterId, userId);
  return { snapshot, settings: getCachedSettingsSync(userId) };
}, displayDelivery.forget);
spindle.on('FRONTEND_SESSION_CLOSED', userScoped(async (raw, userId) => {
  const sessionId = (raw as { frontendSessionId?: string })?.frontendSessionId;
  if (userId && sessionId) {
    displayDelivery.forget(userId);
    frontendLua.disconnect(userId, sessionId);
  }
}));

const { runBinding, dispatchManualTrigger, dispatchButtonClick } = createTriggerDispatcher({
  execute: frontendLua.call,
  ensureActiveCardForChat,
  refreshBgHtml,
  refreshVariables,
});

const messageVarPass = createMessageVarPass({
  stripMessageSetvars: readonlyResolver.stripMessageSetvars,
  refreshMessagesCache,
  invalidateMacroInterceptorForChat,
  log,
  errMsg,
});

createLumiInterceptors({
  executeFrontend: frontendLua.call,
  prepareTriggerContext: readonlyResolver.prepareTriggerContext,
  activeCardByChat,
  captureUserId,
  isPromptRegexAuthoritative: isPromptRegexOwnedChat,
  dispatchPromptRegex: promptRegexRunnerClient.dispatch,
  ensureActiveCardForChat,
  getCachedSettingsSync,
  modulesByNamespaceFromCard,
  resolveReadonly,
  resolveReadonlyMany: readonlyResolver.resolveMany,
  runMessageVarPass: messageVarPass.run,
  runBinding,
  log,
  errMsg,
}).registerAll();

try {
  registerSpindleMacros();
} catch (err) {
  log.warn(`registerSpindleMacros failed: ${errMsg(err)}`);
}

// ---- Modules, world books and viewer ----

const {
  pushModules,
  pushAttachedForCharacter,
  persistModuleTranslation,
  persistCharacterTranslation,
  readAttachedModuleEnvelopes,
  loadAttachedModulesForRuntime,
} = createModulePushes({
  listWorldBookEntries: (bookId, opts) => spindle.world_books.entries.list(bookId, opts),
  translateLang: TRANSLATE_TARGET_LANG,
  readGlobalModuleIds: moduleStore.readGlobalIds,
  readLumirealm: characterStore.read,
  writeLumirealm: characterStore.write,
  readModuleEnvelope: moduleStore.read,
  writeModuleEnvelope: moduleStore.write,
  listModuleStore: moduleStore.list,
  listLumirealmCharacters: characterStore.list,
  listCards,
  pushCards,
  send,
  log,
  errMsg,
});

const viewerAssembly = createViewerAssembly({
  readLumirealm: characterStore.read,
  readModule: (moduleId, userId) => moduleStore.read(userId, moduleId) as never,
  fetchCharacter: async (characterId, userId) =>
    spindle.characters.get(characterId, userId) as unknown as { world_book_ids?: unknown } | null,
  fetchWorldBookMeta: async (wbId, userId) =>
    spindle.world_books.get(wbId, userId) as unknown as { name?: unknown } | null,
  listWorldBookEntries: (wbId, opts) => spindle.world_books.entries.list(wbId, opts),
  translateLang: TRANSLATE_TARGET_LANG,
  log,
  errMsg,
});

const viewerPushDeps: ViewerPushDeps = {
  assembleCharacter: viewerAssembly.assembleCharacter,
  assembleModule: viewerAssembly.assembleModule,
  send,
  warn: log.warn,
  errMsg,
};

const worldBookOps = createWorldBookOps({
  charactersAttachedTo: (moduleId, userId) => charactersAttachedTo(moduleId, userId),
  send,
  log,
  errMsg,
});

const { refreshRisuAssetMap, mutateAssetIndex, mutateTriggerLua } = createAssetTriggerMutate({
  readLumirealm: characterStore.read,
  updateLumirealm: characterStore.update,
  readModuleEnvelope: moduleStore.read,
  writeModuleEnvelope: moduleStore.write,
  pushModules,
  reclaimImageIds: async (imageIds, userId, context) => {
    const live = await buildLiveImageIdSet(buildOrphanDetectDeps(userId));
    const safe = imageIds.filter((id) => !live.liveIds.has(id));
    const shielded = imageIds.length - safe.length;
    if (safe.length === 0) return { deleted: 0, shielded };
    const stats = await deleteImageIds(safe, userId, context);
    return { deleted: stats.deleted, shielded };
  },
  log,
  errMsg,
});

const {
  attachModuleToCharacter,
  detachModuleFromCharacter,
  refreshAttachedModule,
  detachModuleFromAllCharacters,
  invalidateActiveForCharacter,
  charactersAttachedTo,
} = createCharacterModuleAttach({
  readLumirealm: characterStore.read,
  updateLumirealm: characterStore.update,
  readModuleEnvelope: moduleStore.read,
  listLumirealmCharacters: characterStore.list,
  addWorldBookToCharacter: worldBookOps.addWorldBookToCharacter,
  removeWorldBookFromCharacter: worldBookOps.removeWorldBookFromCharacter,
  dispatchModuleArtifactInstall: worldBookOps.dispatchModuleArtifactInstall,
  refreshRisuAssetMap,
  invalidatePending,
  activeCardByChat,
  compiledByCharacter,
  lastSentBgHtmlByChat,
  variableState,
  toggleState,
  ensureActiveCardForChat,
  refreshToggleDefinitions,
  refreshVariables,
  refreshBgHtml,
  send,
  visibleChatForUser: (uid) => lastActiveChatByUser.get(uid),
  onActiveChatEvicted: dropPromptRegexOwnershipForChat,
  log,
  errMsg,
});

const { setGlobalModules, deleteModuleFromStore } = createGlobalModules({ worldBookOps, invalidateActiveForCharacter });

const moduleUploader = createModuleUploader({
  decodeRisum,
  decodeCharx: decodeModuleCharx,
  parseSchema: (data) => risuModuleSchema.safeParse(data) as never,
  newUuid: () => crypto.randomUUID(),
  requestConsent,
  pairAssets: pairModuleAssetsForUpload,
  guessMimeType,
  sniffImageMime,
  getSkipAssetThumbnails,
  uploadImageOne: (input, userId) => spindle.images.upload(input, userId),
  uploadImageMany: (items, opts) => spindle.images.uploadMany(items as never, opts),
  appendToJournal: moduleJournal.append,
  discardCancelled: async (uid, moduleId, ids) => {
    const result = await deleteImageIds(ids, uid, 'cancelled module import');
    if (result.failed > 0) throw new Error(`Import cancelled, but ${result.failed} temporary image(s) could not be removed. Retry orphan cleanup.`);
    await moduleJournal.clear(uid, moduleId);
  },
  syncWorldBook: worldBookOps.syncModuleWorldBook,
  writeEnvelope: moduleStore.write,
  emitProgress: (frame, userId) => send(frame, userId),
  currentTranslatorSchemaVersion: CURRENT_MODULE_SCHEMA_VERSION,
  log,
  errMsg,
});

const lorebookImporter = createLorebookImporter({
  readLumirealm: characterStore.read,
  createWorldBook: (input, userId) => spindle.world_books.create(input, userId),
  updateCharacterWorldBookIds: async (characterId, ids, userId) => {
    expectCharacterEdit(characterId);
    await spindle.characters.update(characterId, { world_book_ids: ids } as never, userId);
  },
  createWorldBookEntry: (bookId, input, userId) =>
    spindle.world_books.entries.create(bookId, input as never, userId),
  send,
  log,
  errMsg,
  parseDirectLorebook,
  mapLoreBook,
});

const regexImporter = createRegexImporter({
  send,
  log,
  errMsg,
  parseDirectRegex,
  mapRegex,
  regexApi: spindle.regex_scripts,
});

// ---- Migrations and repair ----

const { runCharacterMigration, runModuleMigration } = createMigrationsRunner({
  requestCardAccess: (characterName, message, userId) => spindle.modal.confirm({
    title: `Low-level access: ${characterName}`, message, userId,
    confirmLabel: 'Grant access', cancelLabel: 'Keep blocked', variant: 'warning',
  }),
  extensionVersion: EXTENSION_VERSION,
  currentModuleSchemaVersion: CURRENT_MODULE_SCHEMA_VERSION,
  translatorMigrationChecked,
  send,
  deleteRegexRows: deleteRepairRegexRows,
  readModuleEnvelope: moduleStore.read,
  writeModuleEnvelope: moduleStore.write,
  dispatchModuleArtifactInstall: worldBookOps.dispatchModuleArtifactInstall,
  dispatchGlobalModuleArtifactInstall: worldBookOps.dispatchGlobalModuleArtifactInstall,
  isGlobalModule: async (moduleId, userId) => (await moduleStore.readGlobalIds(userId)).includes(moduleId),
  updateLumirealm: characterStore.update,
  invalidateActiveForCharacter,
  toastFor,
  charactersAttachedTo,
  refreshAttachedModule,
  log,
  errMsg,
});

const massMigrations = createMassMigrationsRunner({
  currentCharacterSchemaVersion: CURRENT_CHARACTER_SCHEMA_VERSION,
  currentModuleSchemaVersion: CURRENT_MODULE_SCHEMA_VERSION,
  translatorMigrationChecked,
  getMissingPermissions,
  listModules: moduleStore.list,
  readModuleEnvelope: moduleStore.read,
  listLumirealmCharacters: async (userId) => (await characterStore.list(userId)).map((e) => ({
    character: { id: e.character.id, name: e.character.name ?? null },
    data: e.data,
  })),
  writeLumirealm: (userId, characterId, data) => characterStore.write(characterId, data, userId),
  runModuleMigration,
  runCharacterMigration,
  emitOperationProgress,
  toastFor,
  log,
  errMsg,
});

// The per-chat path retries by itself on the next chat-open, because its gate
// skips without marking translatorMigrationChecked.
subscribeToMissingChanges((missing) => {
  if (missing.length > 0 || capturedUserIds.size === 0) return;
  log.info(`permissions.changed: re-running mass migrations for ${capturedUserIds.size} captured user(s)`);
  const migrations = [
    ['mass module migration', massMigrations.runMassModuleMigrationIfNeeded],
    ['mass character migration', massMigrations.runMassCharacterMigrationIfNeeded],
    ['retired macro migration', massMigrations.runRetiredMacroMigrationIfNeeded],
    ['var-scope migration', massMigrations.runVarScopeMigrationIfNeeded],
  ] as const;
  for (const userId of capturedUserIds) {
    void (async () => {
      for (const [label, run] of migrations) {
        try {
          await run(userId);
        } catch (err) {
          log.warn(`permissions.changed: ${label} retry failed userId=${userId}: ${errMsg(err)}`);
        }
      }
    })();
  }
});

const { applyRepair } = createRepairOrchestrator({
  listLumirealmCharacters: async (userId) => (await characterStore.list(userId)).map((e) => ({
    character: { id: e.character.id, name: e.character.name ?? undefined },
    data: e.data,
  })),
  readLumirealm: characterStore.read,
  updateLumirealm: characterStore.update,
  mergeUserOverrides: (base, patch) => mergeUserOverrides(base, patch as never),
  buildDetachModulesPatch: (base, ids) => buildDetachModulesPatch(base, ids) as never,
  retranslateCharacter: (characterId, characterName, userId, envelope) => retranslateCharacterFromCurrentSource(
    { characterId, characterName, userId, envelope },
    {
      extensionVersion: EXTENSION_VERSION,
      getAvatarImageId: async (charId, uid) => {
        const character = await spindle.characters.get(charId, uid) as { image_id?: unknown };
        return typeof character?.image_id === 'string' && character.image_id.length > 0
          ? character.image_id
          : null;
      },
      installCharacterRegexScripts: (charId, charName, scripts, uid) => installCurrentCharacterRegexScripts(
        { characterId: charId, characterName: charName, scripts, userId: uid },
        { regexApi: spindle.regex_scripts, send, deleteRegexRows: deleteRepairRegexRows, log },
      ),
      writeEnvelope: characterStore.write,
      dispatchSvgRasterize: (charId, charName, tasks, uid) => {
        send({
          type: 'rasterize_svgs',
          characterId: charId,
          characterName: charName,
          svgs: tasks.map((task) => ({
            markerN: task.markerN,
            svg: task.svg,
            classification: task.classification as 'simple' | 'theme-reactive' | 'animated',
            width: task.width,
            height: task.height,
          })),
        }, uid);
      },
      invalidateActiveForCharacter,
      log,
    },
  ),
  readModuleEnvelope: moduleStore.read,
  refreshAttachedModule,
  listStaleModuleRegexIds,
  listStaleCharRegexIds,
  deleteRegexRows: deleteRepairRegexRows,
  clearDeadJournals,
  send,
  emitOperationProgress,
  log,
  errMsg,
});

// ---- Host events ----

const lifecycle = createLifecycleEventHandlers({
  captureUserId,
  extractIds,
  dumpPayload,
  activeCardByChat,
  lastActiveChatByUser,
  lastSentBgHtmlByChat,
  compiledByCharacter,
  worldBookIdsByCharacter,
  variableState,
  toggleState,
  ensureActiveCardForChat,
  invalidateActiveForCharacter,
  onActiveChatEvicted: dropPromptRegexOwnershipForChat,
  invalidateMacroInterceptorForChat,
  invalidateListenEditPreload,
  refreshMessagesCache,
  invalidateMessagesCache: invalidateCachedMessages,
  clearActiveAssetIndexes,
  clearActiveCharacterImage,
  clearActiveScriptstateDefaults,
  clearActiveLorebook,
  clearVarOverlay,
  refreshPersonaImage,
  refreshBgHtml,
  refreshVariables,
  refreshToggleDefinitions,
  runBinding,
  runMessageVarPass: messageVarPass.run,
  generationEndedBindings: GENERATION_ENDED_BINDINGS,
  consumeOwnChatChange,
  consumeOwnCharacterEdit,
  recompileDerivedPayload: async (characterId, userId) => {
    try {
      await characterStore.update(characterId, userId, (cur) => {
        const result = recompileDerivedPayload(cur);
        if (result === null) return cur;
        log.info(`recompile-derived: char=${characterId} rebuilt [${result.changed.join(',')}]`);
        return result.next;
      });
    } catch (err) {
      log.warn(`recompile-derived: char=${characterId} failed: ${errMsg(err)}`);
    }
  },
  consumeIfOurWrite,
  send,
  sendSetActiveChat,
  setChatStyleMode,
  listCards,
  pushCards,
  deleteCardByChar,
  isCharacterOwnedWorldBook: async (worldBookId, characterId, userId) => {
    const metadata = (await spindle.world_books.get(worldBookId, userId))?.metadata;
    return metadata?.auto_managed_by_character === true
      && (metadata.source_character_id ?? characterId) === characterId;
  },
  journalStorage,
  readImageJournalFile,
  clearImageJournal,
  buildLiveImageIdSet,
  buildOrphanDetectDepsExcluding,
  deleteImageIds,
  emitOperationProgress,
  chatsGet: (chatId, userId) => spindle.chats.get(chatId, userId) as Promise<{ character_id?: string } | null>,
  log,
  errMsg,
});

spindle.on('SETTINGS_UPDATED', userScoped(lifecycle.SETTINGS_UPDATED));
spindle.on('CHAT_SWITCHED', userScoped(lifecycle.CHAT_SWITCHED));
spindle.on('PERSONA_CHANGED', userScoped(lifecycle.PERSONA_CHANGED));
spindle.on('CHAT_CHANGED', userScoped(async (raw, userId) => {
  const payload = raw as { chatId?: string; chat?: { id?: string } };
  const chatId = payload.chatId ?? payload.chat?.id;
  if (chatId) invalidateLocalLore(chatId);
  await lifecycle.CHAT_CHANGED(raw, userId);
}));
spindle.on('MESSAGE_SENT', userScoped(lifecycle.MESSAGE_SENT));
spindle.on('GENERATION_STARTED', userScoped(lifecycle.GENERATION_STARTED));
spindle.on('GENERATION_ENDED', userScoped(lifecycle.GENERATION_ENDED));
spindle.on('GENERATION_STOPPED', userScoped(lifecycle.GENERATION_STOPPED));
spindle.on('MESSAGE_SWIPED', userScoped(lifecycle.MESSAGE_SWIPED));
spindle.on('MESSAGE_EDITED', userScoped(lifecycle.MESSAGE_EDITED));
spindle.on('MESSAGE_DELETED', userScoped(lifecycle.MESSAGE_DELETED));
spindle.on('CHAT_DELETED', userScoped(async (raw, userId) => {
  const payload = raw as { chatId?: string; id?: string };
  const chatId = payload.chatId ?? payload.id;
  if (chatId) invalidateLocalLore(chatId);
  await lifecycle.CHAT_DELETED(raw, userId);
}));
spindle.on('CHARACTER_DELETED', userScoped(lifecycle.CHARACTER_DELETED));
spindle.on('CHARACTER_CREATED', userScoped(lifecycle.CHARACTER_CREATED));
spindle.on('CHARACTER_EDITED', userScoped(lifecycle.CHARACTER_EDITED));
spindle.on('WORLD_BOOK_CHANGED', userScoped(lifecycle.WORLD_BOOK_CHANGED));
spindle.on('WORLD_BOOK_DELETED', userScoped(lifecycle.WORLD_BOOK_DELETED));
spindle.on('WORLD_BOOK_ENTRY_CHANGED', userScoped(lifecycle.WORLD_BOOK_ENTRY_CHANGED));
spindle.on('WORLD_BOOK_ENTRY_DELETED', userScoped(lifecycle.WORLD_BOOK_ENTRY_DELETED));

// ---- Frontend messages ----

const realm = setupRealmBackend({
  importPreparedCard,
  send: (msg, userId) => send(msg, userId),
  log,
  importCardFromBytes,
  createPreset: (input, uid) => spindle.presets.create(input, uid),
  deletePreset: (presetId, uid) => spindle.presets.delete(presetId, uid),
  translatePresetLabels: (preset, opts) => translatePresetLabels(preset, opts, { generate: generatePresetLabels }),
  regexApi: spindle.regex_scripts,
  notifyImportProgress: (progress, uid) => send(progress as never, uid),
  toast: (msg, kind) => {
    if (kind === 'error') spindle.toast?.error(msg);
    else if (kind === 'warning') spindle.toast?.warning(msg);
    else spindle.toast?.success(msg);
  },
});

const assetsHandlerDeps: AssetsHandlerDeps = {
  blockedByRepair,
  mutateAssetIndex,
  viewerPushDeps,
  charactersAttachedTo,
  invalidateActiveForCharacter,
  refreshRisuAssetMap,
  log,
  errMsg,
};
const handlers = createHandlerRegistry({
  // Import
  pendingImportCompletions,
  lastSentBgHtmlByChat,
  activeCardByChat,
  lastActiveChatByUser,
  getMissingPermissions,
  permissionPurpose: PERMISSION_PURPOSE,
  listCards,
  pushCards,
  ensureActiveCardForChat,
  sendSetActiveChat,
  setChatStyleMode,
  invalidateMacroInterceptorForChat,
  refreshBgHtml,
  refreshVariables,
  importFile: realm.importFile,
  getUpload,
  deleteUpload,
  applySvgRasterIndex,
  maybeFinalizeImport,
  characterGet: async (cid, uid) => {
    try {
      const c = await spindle.characters.get(cid, uid);
      return c ? { ...(c.name ? { name: c.name } : {}) } : null;
    } catch { return null; }
  },
  deleteCardByChar,
  notifyMissingPermissions: (msg, uid) => spindle.sendToFrontend(msg as never, uid),
  lorebookImporter,
  regexImporter,

  // Consent, triggers, variables and settings
  pendingConsents,
  resolveAlertDismissal,
  resolvePickResolution,
  dispatchManualTrigger,
  dispatchButtonClick,
  writeLocalVariable,
  writeToggleValue,
  setLocalTogglesEnabled,
  removeLocalToggle,
  refreshToggleDefinitions,
  getSettingsForUser,
  applySettingsPatch,
  normalizeSettingsPatch,
  persistModuleTranslation,
  persistCharacterTranslation,
  listConnectionsForUser,
  listImageConnectionsForUser: async (uid) => {
    if (!spindle.imageGen?.listConnections) return [];
    try {
      const list = await spindle.imageGen.listConnections(uid);
      return list.map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.provider,
        model: c.model,
        is_default: c.is_default,
      }));
    } catch (err) {
      log.warn(`listImageConnectionsForUser failed: ${err}`);
      return [];
    }
  },
  setScreenDims,
  applyActivePreset: (userId, presetId) => applyActivePreset(spindle.regex_scripts, userId, presetId),

  // Modules
  worldBookIdsByCharacter,
  setGlobalModules,
  recordGlobalModuleArtifacts: async (moduleId, artifacts, userId) => {
    await moduleStore.writeGlobalArtifacts(userId, moduleId, artifacts);
  },
  processModuleUpload: (bytes, fileName, userId, control) =>
    withAssetUpload(() => moduleUploader.upload(bytes, fileName, userId, control)),
  processRisumUpload: (uploadId, fileName, userId, control) => withAssetUpload(async () => {
    const source = await openRisumUpload(async (offset) => {
      control.signal.throwIfAborted();
      return readUploadChunk(uploadId, offset, userId);
    });
    log.info(`processModuleUpload: file=${fileName} bytes=${source.size} userId=${userId} mode=chunked`);
    return moduleUploader.uploadSource(source, fileName, userId, control);
  }),
  nudgeGc,
  readModuleEnvelope: moduleStore.read,
  writeModuleEnvelope: moduleStore.write,
  readModuleImageJournalImageIds: async (uid, moduleId) => (await moduleJournal.read(uid, moduleId))?.imageIds ?? [],
  clearModuleImageJournal: moduleJournal.clear,
  deleteModuleFromStore,
  deleteSharedWorldBook: async (wbId, uid) => { await spindle.world_books.delete(wbId, uid); },
  detachModuleFromAllCharacters,
  attachModuleToCharacter,
  detachModuleFromCharacter,
  charactersAttachedTo,
  refreshAttachedModule,
  pushModules,
  pushAttachedForCharacter,
  mergeUserOverrides,

  // Viewer, assets and export
  charactersApi,
  updateLumirealm,
  invalidateActiveForCharacter,
  blockedByRepair,
  mutateAssetIndex,
  mutateTriggerLua,
  refreshRisuAssetMap,
  viewerAssembly,
  viewerPushDeps,
  getWorldBookEntry: (entryId, userId) => spindle.world_books.entries.get(entryId, userId),
  updateWorldBookEntry: (entryId, input, userId) => spindle.world_books.entries.update(entryId, input, userId),
  exportArchive: async (plan, userId, frontendSessionId) => {
    if (!frontendSessionId) throw new Error('Export requires an authenticated browser session');
    const result = await buildStagedArchive(spindle, plan, userId);
    spindle.sendToFrontend({ type: 'export_ready', ...result }, userId, { frontendSessionId });
  },
  readCharacterForExport,
  listCharacterRegexRows,
  listWorldBookEntries,

  // Cleanup, repair and logs
  assetUploadsInFlightRef,
  repairInFlightByUser,
  getImage: (id, userId) => spindle.images.get(id, userId),
  scanOrphanedImages,
  buildOrphanDetectDeps,
  deleteImageIds,
  scanRepairTargets,
  applyRepair,
  extensionVersion: EXTENSION_VERSION,
  readHostBuild: () => readHostBuildReport(runtimeVersionInfo, spindle.version as unknown as { readonly getInfo: () => Promise<LumiverseBuildInfo> }),
  logStore,
  isLogThreshold,
  ensureLogStateLoaded,
  persistLogState,
  userStorage,

  emitOperationProgress,
  send,
  log,
  errMsg,
});

const receiveHostService = createHostServices(spindle, getSkipAssetThumbnails);

spindle.onFrontendMessage(userScoped(async (raw, userId, frontendSessionId) => {
  if ((raw as { type?: unknown } | null)?.type === 'lv_host_check') return;
  captureUserId(userId, 'frontend-message');
  markFrontendReady(userId);
  const msg = raw as FrontendToBackend;
  if (!isLogTransportNoise(msg.type)) {
    log.trace(`frontend msg type=${msg.type} userId=${userId ?? '<none>'}`);
  }
  // Every authenticated frontend socket carries a userId. Without one, any
  // reply would broadcast to all connected users.
  if (!userId) {
    log.warn(`frontend msg type=${msg.type} dropped: no userId`);
    return;
  }
  if (await receiveHostService(raw, userId, frontendSessionId)) return;
  if (await frontendLua.receive(raw, userId, frontendSessionId)) return;
  const ctx: HandlerCallCtx = { userId, send, log, errMsg, ...(frontendSessionId ? { frontendSessionId } : {}) };
  try {
    if (isRealmFrontendMessage(msg)) {
      await realm.handle(msg, userId);
      return;
    }
    const handler = handlers[msg.type] as Handler<typeof msg.type>;
    await handler(msg as never, ctx);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error(`Frontend message handler error (type=${(msg as { type?: string }).type ?? '?'}): ${message}`);
    send({ type: 'error', message }, userId);
  }
}));
