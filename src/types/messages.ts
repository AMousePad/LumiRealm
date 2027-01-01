import type {
  RealmFrontendToBackend,
  RealmBackendToFrontend,
} from '../realm/messages.js';
import type { DisplayUpdate, RuntimeConfig } from '../frontend-lua/state-contract.js';
import type { HostBuildReport } from '../util/version-check.js';

export interface CardSummary {
  readonly character_id: string;
  readonly character_name: string | null;
  readonly translated_character_name?: string;
  readonly translator_version: string;
  readonly uses_lua: boolean;
  readonly stored_at: number;
  readonly last_opened_at?: number;
}

export interface ImportProgress {
  readonly phase:
    | 'decoding'
    | 'translating'
    | 'awaiting_consent'
    | 'creating_character'
    | 'uploading_assets'
    | 'saving_payload'
    | 'done'
    | 'error';
  readonly message: string;
  readonly fraction: number | null;
}

export interface OrphanAssetEntry {
  readonly id: string;
  readonly filename: string;
  readonly mime: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly url: string;
  readonly ownerCharacterId: string | null;
  readonly createdAt: number;
}

export interface RepairCardTarget {
  readonly characterId: string;
  readonly characterName: string;
  readonly canRetranslate: boolean;
  readonly attachedModuleCount: number;
}

export interface RepairModuleTarget {
  readonly moduleId: string;
  readonly moduleName: string | null;
  readonly missing: boolean;
  readonly attachmentCount: number;
}

export interface RepairScanSummary {
  readonly staleModuleRegex: number;
  readonly staleCharRegex: number;
  readonly deadJournals: number;
  readonly charactersToRetranslate: number;
  readonly modulesToReattach: number;
  readonly danglingModuleRefs: number;
  readonly cardTargets: readonly RepairCardTarget[];
  readonly moduleTargets: readonly RepairModuleTarget[];
  readonly elapsedMs: number;
}

export interface RepairApplyOptions {
  readonly applyStaleModuleRegex: boolean;
  readonly applyStaleCharRegex: boolean;
  readonly applyDeadJournals: boolean;
  readonly applyForceRetranslate: boolean;
  readonly characterIds?: readonly string[];
  readonly moduleIds?: readonly string[];
}

export interface RepairApplyResult {
  readonly staleModuleRegexDeleted: number;
  readonly staleCharRegexDeleted: number;
  readonly deadJournalsCleared: number;
  readonly charactersRetranslated: number;
  readonly charactersSkippedLegacy: number;
  readonly modulesReattached: number;
  readonly modulesScrubbed: number;
  readonly failures: readonly string[];
  readonly elapsedMs: number;
}

export type ViewerSourceRef =
  | { readonly kind: 'character'; readonly characterId: string }
  | { readonly kind: 'module'; readonly moduleId: string };

export interface PendingRegexScriptMsg {
  readonly name: string;
  readonly script_id: string;
  readonly find_regex: string;
  readonly replace_string: string;
  readonly flags: string;
  readonly placement: readonly string[];
  readonly scope: 'global' | 'character' | 'chat';
  readonly scope_id: string | null;
  readonly target: 'prompt' | 'response' | 'display';
  readonly min_depth: number | null;
  readonly max_depth: number | null;
  readonly trim_strings: readonly string[];
  readonly run_on_edit: boolean;
  readonly substitute_macros: 'none' | 'find' | 'raw' | 'escaped' | 'after';
  readonly disabled: boolean;
  readonly sort_order: number;
  readonly description: string;
  readonly folder: string;
  readonly metadata: Record<string, unknown>;
}

export type FrontendToBackend =
  | { type: 'get_cards' }
  | { type: 'display_writeback'; chatId: string; vars: Record<string, string> }
  | {
      type: 'import_card_from_upload';
      uploadId: string;
      fileName: string;
      presetLabelTranslation?: { readonly connectionId: string };
    }
  | {
      type: 'import_text_from_upload';
      uploadId: string;
      kind: 'lorebook' | 'regex';
      filename?: string;
      characterId: string | null;
    }
  | {
      type: 'consent_response';
      requestId: string;
      confirmed: boolean;
    }
  | { type: 'delete_card'; characterId: string }
  | {
      type: 'manual_trigger';
      triggerName: string;
      triggerId?: string;
      chatId: string;
    }
  | {
      type: 'manual_button_click';
      btn: string;
      btnId?: string;
      chatId: string;
    }
  | {
      type: 'screen_dims';
      width: number;
      height: number;
    }
  | { type: 'active_preset'; presetId: string | null }
  | { type: 'request_risu_presets' }
  | {
      type: 'upgrade_preset_from_upload';
      presetId: string;
      uploadId: string;
      fileName: string;
    }
  | {
      type: 'request_variables_snapshot';
      chatId: string;
    }
  | {
      type: 'set_variable';
      chatId: string;
      scope: 'local';
      key: string;
      value: string;
    }
  | {
      type: 'delete_variable';
      chatId: string;
      scope: 'local';
      key: string;
    }
  | {
      type: 'request_settings';
    }
  | {
      type: 'update_settings';
      patch: {
        readonly auxConnectionId?: string | null;
        readonly auxModelOverride?: string | null;
        readonly auxSamplers?: AuxSamplersWire;
        readonly submodelConnectionId?: string | null;
        readonly submodelModelOverride?: string | null;
        readonly submodelSamplers?: AuxSamplersWire;
        readonly auxPrefillCompat?: boolean;
        readonly submodelPrefillCompat?: boolean;
        readonly auxDebugCaptureRequest?: boolean;
        readonly auxDebugCaptureResponse?: boolean;
        readonly legacyMediaFindings?: boolean;
        readonly translateEnabled?: boolean;
        readonly skipAssetThumbnails?: boolean;
        readonly imageConnectionId?: string | null;
        readonly imageModelOverride?: string | null;
        readonly naiSettings?: Partial<NaiSettingsWire>;
      };
    }
  | {
      type: 'cache_module_translation';
      moduleId: string;
      lang: string;
      name?: string;
      description?: string;
      lorebook?: ReadonlyArray<{ readonly sourceHash: string; readonly comment?: string }>;
      toggles?: ReadonlyArray<{ readonly original: string; readonly translated: string }>;
    }
  | {
      type: 'cache_character_translation';
      characterId: string;
      lang: string;
      name?: string;
      lorebook?: ReadonlyArray<{ readonly sourceHash: string; readonly comment?: string }>;
      toggles?: ReadonlyArray<{ readonly original: string; readonly translated: string }>;
    }
  | {
      type: 'request_connections_list';
    }
  | {
      type: 'request_image_connections_list';
    }
  | { type: 'cancel_module_import'; uploadId: string; stagedUpload?: boolean }
  | { type: 'process_module_from_upload'; uploadId: string; fileName: string }
  | { type: 'request_modules' }
  | { type: 'delete_module'; moduleId: string; requestId?: string }
  | { type: 'attach_module'; characterId: string; moduleId: string; requestId?: string }
  | { type: 'detach_module'; characterId: string; moduleId: string; requestId?: string }
  | { type: 'set_global_modules'; moduleIds: readonly string[]; requestId?: string }
  | { type: 'export_module'; moduleId: string }
  | { type: 'export_character'; characterId: string }
  | {
      type: 'request_viewer_data';
      source: ViewerSourceRef;
    }
  | {
      type: 'set_viewer_lorebook_entry_disabled';
      source: ViewerSourceRef;
      worldBookId: string;
      entryId: string;
      disabled: boolean;
    }
  | {
      type: 'add_assets';
      source: { kind: 'character'; characterId: string }
        | { kind: 'module'; moduleId: string };
      entries: ReadonlyArray<{
        assetName: string;
        imageId: string;
        ext?: string;
      }>;
    }
  | {
      type: 'rename_asset';
      source: { kind: 'character'; characterId: string }
        | { kind: 'module'; moduleId: string };
      oldName: string;
      newName: string;
    }
  | {
      type: 'delete_assets';
      source: { kind: 'character'; characterId: string }
        | { kind: 'module'; moduleId: string };
      assetNames: readonly string[];
    }
  | {
      type: 'set_default_variables_text';
      characterId: string;
      text: string | null;
    }
  | {
      type: 'import_lorebook';
      characterId: string | null;
      json: string;
      filename?: string;
    }
  | {
      type: 'import_regex';
      json: string;
      filename?: string;
      characterId?: string | null;
    }
  | {
      type: 'set_trigger_lua';
      source: { kind: 'character'; characterId: string }
        | { kind: 'module'; moduleId: string };
      triggerIndex: number;
      lua: string;
    }
  | {
      type: 'set_background_html';
      characterId: string;
      html: string | null;
    }
  | {
      type: 'set_module_background_embedding';
      moduleId: string;
      html: string | null;
    }
  | {
      type: 'module_artifacts_installed';
      requestId?: string;
      characterId: string | null;
      moduleId: string;
      worldBookId: string | null;
      regexScriptIds: readonly string[];
      ok: boolean;
      cleanupCompleted: boolean;
    }
  | {
      type: 'regex_scripts_installed';
      requestId: string;
      ok: boolean;
      cleanupCompleted: boolean;
    }
  | {
      type: 'repair_regex_rows_deleted';
      requestId: string;
      deleted: number;
      ok: boolean;
    }
  | {
      type: 'module_artifacts_uninstalled';
      characterId: string | null;
      moduleId: string;
      ok: boolean;
    }
  | {
      type: 'request_toggle_definitions';
      chatId: string;
    }
  | {
      type: 'set_toggle';
      chatId: string;
      key: string;
      value: string | null;
    }
  | { type: 'set_local_toggles'; chatId: string; enabled: boolean }
  | { type: 'remove_local_toggle'; chatId: string; key: string }
  | {
      type: 'register_svg_raster_index';
      characterId: string;
      imageIdByMarker: Readonly<Record<string, string | null>>;
    }
  | { type: 'request_orphan_scan' }
  | { type: 'delete_orphan_assets'; imageIds: readonly string[] }
  | { type: 'request_repair_scan' }
  | { type: 'apply_repair'; requestId: string; options: RepairApplyOptions }
  | { type: 'request_repair_result'; requestId: string }
  | { type: 'log_request_state' }
  | {
      type: 'log_set_state';
      enabled: boolean;
      includeChatData: boolean;
      level?: LogLevelWire;
    }
  | { type: 'log_request_export' }
  | { type: 'log_clear' }
  | { type: 'alert_dismissed'; requestId: string }
  | { type: 'pick_resolved'; requestId: string; value: string | null }
  | RealmFrontendToBackend;

export type BackendToFrontend =
  | { type: 'toggle_preferences_changed'; chatId: string }
  | { type: 'cards_updated'; cards: readonly CardSummary[] }
  | {
      type: 'import_progress';
      importId?: string;
      phase: ImportProgress['phase'];
      cancellable?: boolean;
      cancelled?: boolean;
      message: string;
      fraction: number | null;
      characterId?: string;
      error?: string;
    }
  | {
      type: 'consent_prompt';
      requestId: string;
      title: string;
      message: string;
      confirmLabel: string;
      cancelLabel: string;
    }
  | {
      type: 'install_regex_scripts';
      characterId: string;
      characterName: string;
      scripts: readonly PendingRegexScriptMsg[];
      cleanupStale: boolean;
      requestId?: string;
    }
  | {
      type: 'standalone_regex_install';
      ok: boolean;
      scripts: readonly PendingRegexScriptMsg[];
      parsed: number;
      dropped: number;
      folder: string;
      characterId: string | null;
      reason?: string;
    }
  | {
      type: 'notify_legacy_card_needs_reimport';
      characterId: string;
      characterName: string;
    }
  | {
      type: 'notify_legacy_preset_needs_upgrade';
      presetId: string;
      presetName: string;
    }
  /** Presets that an earlier version translated at import, which only their original file can upgrade. */
  | { type: 'risu_presets_pushed'; legacy: readonly { readonly id: string; readonly name: string }[] }
  | {
      type: 'notify_missing_permissions';
      missing: readonly string[];
      purposes: Readonly<Record<string, string>>;
    }
  | {
      type: 'notify_bridge_status';
      offline: boolean;
      missingPermissions: readonly string[];
      forCaller?: string;
    }
  | {
      type: 'render_bg_html';
      chatId: string;
      bgHtml: string;
    }
  | {
      type: 'clear_bg_html';
      chatId: string;
    }
  | {
      type: 'set_active_chat';
      chatId: string | null;
      characterId?: string | null;
    }
  | { type: 'display_snapshot_available'; chatId: string; characterId: string }
  | { type: 'display_update'; snapshot: DisplayUpdate; reason?: 'gui-reload' }
  | {
      type: 'display_snapshot';
      snapshot: RuntimeConfig;
      reason?: 'gui-reload';
    }
  | {
      type: 'set_variables';
      chatId: string;
      seq: number;
      scopes: VariableScopes;
      localToggles?: { readonly enabled: boolean; readonly pinned: readonly string[] };
      defaults: Readonly<Record<string, string>>;
      defaultsCardSide?: Readonly<Record<string, string>>;
      characterId?: string | null;
      ts: number;
    }
  | {
      type: 'settings_pushed';
      settings: {
        readonly schema_version: 1;
        readonly auxConnectionId: string | null;
        readonly auxModelOverride: string | null;
        readonly auxSamplers: AuxSamplersWire;
        readonly submodelConnectionId: string | null;
        readonly submodelModelOverride: string | null;
        readonly submodelSamplers: AuxSamplersWire;
        readonly auxPrefillCompat: boolean;
        readonly submodelPrefillCompat: boolean;
        readonly auxDebugCaptureRequest: boolean;
        readonly auxDebugCaptureResponse: boolean;
        readonly legacyMediaFindings: boolean;
        readonly translateEnabled: boolean;
        readonly skipAssetThumbnails: boolean;
        readonly imageConnectionId: string | null;
        readonly imageModelOverride: string | null;
        readonly naiSettings: NaiSettingsWire;
      };
    }
  | {
      type: 'aux_debug_capture';
      id: number;
      ts: number;
      kind: 'request' | 'response' | 'error';
      channel?: 'aux' | 'submodel';
      chatId: string | null;
      auxConnectionId: string | null;
      auxModelOverride: string | null;
      elapsedMs: number | null;
      payload: unknown;
    }
  | {
      type: 'connections_list_pushed';
      error?: string;
      connections: readonly {
        readonly id: string;
        readonly name: string;
        readonly provider: string;
        readonly model: string;
        readonly is_default: boolean;
      }[];
    }
  | {
      type: 'image_connections_list_pushed';
      error?: string;
      connections: readonly {
        readonly id: string;
        readonly name: string;
        readonly provider: string;
        readonly model: string;
        readonly is_default: boolean;
      }[];
    }
  | {
      type: 'modules_pushed';
      modules: readonly ModuleSummary[];
      attached_by_character?: Readonly<Record<string, readonly AttachedModuleSummary[]>>;
      global_module_ids?: readonly string[];
    }
  | {
      type: 'attached_modules_pushed';
      characterId: string;
      attached: readonly AttachedModuleSummary[];
    }
  | {
      type: 'export_ready';
      fileId: string;
      fileName: string;
      skippedAssets: readonly string[];
    }
  | {
      type: 'viewer_data_pushed';
      data: ViewerData;
    }
  | {
      type: 'viewer_lorebook_entry_disabled_result';
      source: ViewerSourceRef;
      worldBookId: string;
      entryId: string;
      disabled: boolean;
      ok: boolean;
      error?: string;
    }
  | {
      type: 'lorebook_import_result';
      characterId: string | null;
      ok: boolean;
      written: number;
      dropped: number;
      worldBookId?: string;
      worldBookName?: string;
      reason?: string;
    }
  | {
      type: 'cleanup_character_artifacts';
      characterId: string;
      worldBookIds: readonly string[];
    }
  | {
      type: 'install_module_artifacts';
      characterId: string | null;
      moduleId: string;
      regexScripts: readonly PendingRegexScriptMsg[];
      cleanupStale: boolean;
      requestId?: string;
    }
  | {
      type: 'uninstall_module_artifacts';
      characterId: string | null;
      moduleId: string;
      worldBookId: string | null;
      regexScriptIds: readonly string[];
    }
  | {
      type: 'set_toggle_definitions';
      chatId: string;
      seq: number;
      toggles: readonly SidebarToggleWire[];
      attribution: Readonly<Record<string, AttributionWire>>;
      ts: number;
    }
  | { type: 'error'; message: string; request?: FrontendToBackend['type']; chatId?: string }
  | {
      type: 'rasterize_svgs';
      characterId: string;
      characterName: string;
      svgs: readonly {
        readonly markerN: number;
        readonly svg: string;
        readonly classification: 'simple' | 'theme-reactive' | 'animated';
        readonly width: number;
        readonly height: number;
      }[];
    }
  | { type: 'open_settings_cleanup' }
  | {
      type: 'operation_progress';
      operationId: string;
      phase: 'started' | 'progress' | 'done' | 'error';
      title: string;
      message: string;
      fraction: number | null;
      error?: string;
    }
  | { type: 'orphan_scan_started' }
  | {
      type: 'orphan_scan_result';
      orphans: readonly OrphanAssetEntry[];
      summary: {
        readonly scannedTotal: number;
        readonly liveCharacterRefs: number;
        readonly liveModuleRefs: number;
        readonly liveJournalRefs: number;
        readonly charactersScanned: number;
        readonly modulesScanned: number;
        readonly elapsedMs: number;
        readonly totalOrphans: number;
        readonly truncated: boolean;
        readonly orphanRegexCleaned?: number;
      };
      error?: string;
    }
  | {
      type: 'orphan_delete_result';
      requested: number;
      deleted: number;
      absent: number;
      failed: number;
      skipped: number;
      skippedIds: readonly string[];
      error?: string;
    }
  | {
      type: 'repair_scan_result';
      summary: RepairScanSummary;
      error?: string;
    }
  | {
      type: 'repair_apply_result';
      result: RepairApplyResult;
      error?: string;
    }
  | {
      type: 'delete_repair_regex_rows';
      requestId: string;
      ids: readonly string[];
    }
  | {
      type: 'log_state_pushed';
      enabled: boolean;
      includeChatData: boolean;
      level?: LogLevelWire;
      eventCount: number;
      bufferBytes: number;
    }
  | {
      type: 'log_export_pushed';
      events: readonly LogEventWire[];
      session: {
        readonly extensionVersion: string;
        readonly lumiverse: HostBuildReport;
        readonly userId: string | null;
        readonly activeChatId: string | null;
        readonly activeCharacterId: string | null;
      };
    }
  | {
      type: 'request_alert';
      requestId: string;
      message: string;
      kind?: 'info' | 'error';
    }
  | {
      type: 'request_pick';
      requestId: string;
      title: string;
      options: readonly string[];
    }
  | RealmBackendToFrontend;

export interface LogEventWire {
  readonly ts: number;
  readonly level: 'error' | 'warn' | 'info' | 'debug' | 'trace';
  readonly category: string;
  readonly message: string;
}

export type LogLevelWire = 'silent' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export interface AttributionWire {
  readonly name: string;
  readonly translatedName?: string;
  readonly moduleId: string;
}

export type SidebarToggleWire =
  | {
      readonly type: 'group';
      readonly key?: string;
      readonly value?: string;
      readonly translatedValue?: string;
      readonly moduleId?: string;
    }
  | {
      readonly type: 'groupEnd';
      readonly key?: string;
      readonly value?: string;
      readonly translatedValue?: string;
      readonly moduleId?: string;
    }
  | {
      readonly type: 'caption';
      readonly key?: string;
      readonly value: string;
      readonly translatedValue?: string;
      readonly moduleId?: string;
    }
  | {
      readonly type: 'divider';
      readonly key?: string;
      readonly value?: string;
      readonly translatedValue?: string;
      readonly moduleId?: string;
    }
  | {
      readonly type: 'select';
      readonly key: string;
      readonly value: string;
      readonly translatedValue?: string;
      readonly options: readonly string[];
      readonly translatedOptionsByOriginal?: Readonly<Record<string, string>>;
      readonly moduleId?: string;
    }
  | {
      readonly type: 'text' | 'textarea' | 'checkbox';
      readonly key: string;
      readonly value: string;
      readonly translatedValue?: string;
      readonly options?: readonly string[];
      readonly moduleId?: string;
    };

interface NaiSettingsWire {
  readonly model: string | null;
  readonly resolution: string;
  readonly sampler: string;
  readonly steps: number;
  readonly guidance: number;
  readonly negativePrompt: string | null;
  readonly smea: boolean;
  readonly smeaDyn: boolean;
  readonly seed: number | null;
  readonly qualityToggle: boolean;
  readonly ucPreset: number;
}

interface AuxSamplersWire {
  readonly temperature: number | null;
  readonly maxTokens: number | null;
  readonly contextSize: number | null;
  readonly topP: number | null;
  readonly minP: number | null;
  readonly topK: number | null;
  readonly frequencyPenalty: number | null;
  readonly presencePenalty: number | null;
  readonly repetitionPenalty: number | null;
}

export interface VariableScopes {
  readonly local: Readonly<Record<string, string | null>>;
  readonly global: Readonly<Record<string, string | null>>;
  readonly chat: Readonly<Record<string, string | null>>;
}

export interface ModuleSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly translatedName?: string;
  readonly translatedDescription?: string;
  readonly filename: string;
  readonly uploaded_at: number;
  readonly lorebook_count: number;
  readonly regex_count: number;
  readonly trigger_count: number;
  readonly asset_count: number;
  readonly low_level_access: boolean;
  readonly has_cjs: boolean;
}

export interface ViewerData {
  readonly source:
    | { readonly kind: 'character'; readonly characterId: string; readonly name: string }
    | { readonly kind: 'module'; readonly moduleId: string; readonly name: string };
  readonly lorebook: readonly ViewerLorebookGroup[];
  readonly regex: readonly ViewerRegexEntry[];
  readonly triggers: readonly ViewerTriggerEntry[];
  readonly assets: readonly ViewerAssetEntry[];
  readonly cjs: string | null;
  readonly backgroundHtml: string | null;
  readonly defaultVariablesText: string;
  readonly defaultVariablesUserEdited: boolean;
  readonly ts: number;
  readonly fetchWarnings: readonly string[];
  readonly lorebookNeedsReimport?: boolean;
  readonly creatorNotes?: string;
}

export interface ViewerLorebookGroup {
  readonly groupName: string;
  readonly translatedGroupName?: string;
  readonly groupId: string;
  readonly moduleId?: string;
  readonly entries: readonly ViewerLorebookEntry[];
}

export interface ViewerLorebookEntry {
  readonly key: readonly string[];
  readonly content: string;
  readonly comment?: string;
  readonly disabled?: boolean;
  readonly constant?: boolean;
  readonly id: string;
  readonly arrayIndex?: number | null;
  readonly orderValue?: number;
  readonly priority?: number;
  readonly position?: number;
  readonly depth?: number;
  readonly fromRisu?: boolean;
  readonly risuMode?: string;
  readonly risuFolderKey?: string;
  readonly risuFolderRef?: string;
  readonly translatedComment?: string;
  readonly sourceHash?: string;
}

export interface ViewerRegexEntry {
  readonly id: string;
  readonly name: string;
  readonly find: string;
  readonly replace: string;
  readonly placement: string;
  readonly target: string;
  readonly disabled: boolean;
  readonly moduleId: string | null;
  readonly divider?: boolean;
}

export interface ViewerTriggerEntry {
  readonly id: string;
  readonly name: string;
  readonly bindingType: string;
  readonly lua: string | null;
  readonly effectCount: number;
  readonly effects: readonly ViewerTriggerEffectSummary[];
}

export interface ViewerTriggerEffectSummary {
  readonly type: string;
  readonly indent: number;
  readonly summary: string;
}

export interface ViewerAssetEntry {
  readonly name: string;
  readonly url: string;
  readonly multi: boolean;
  readonly ext?: string;
}

export interface ModuleLorebookEntry {
  readonly key: readonly string[];
  readonly content: string;
  readonly comment?: string;
  readonly constant?: boolean;
  readonly disabled?: boolean;
  readonly position?: string;
  readonly priority?: number;
  readonly order?: number;
  readonly secondary_keys?: readonly string[];
  readonly selective?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AttachedModuleSummary {
  readonly id: string;
  readonly name: string;
  readonly translatedName?: string;
}
