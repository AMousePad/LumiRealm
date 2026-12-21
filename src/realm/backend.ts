import type { RealmFrontendToBackend, RealmBackendToFrontend } from './messages.js';
import { searchRealm, getRealmInfo, downloadRealmCard } from './api.js';
import { convertToCharx, type ImportFormatConversion } from './import-formats/index.js';
import { withStagedCard, type PreparedCard } from '../core/charx/staged-reader.js';
import { readStagedBytes } from '../host-services/files.js';
import type { SpindleFileSource } from 'lumiverse-spindle-types';
declare const spindle: SpindleAPI;
import type { RegexScriptCreateDTO, RegexScriptDTO, SpindleAPI, UserPresetCreateDTO, UserPresetDTO } from 'lumiverse-spindle-types';
import { isRisuPresetBytes, decodeRisuPreset } from '../core/preset/risup-decoder.js';
import { translateRisuPreset } from '../core/preset/risup-translator.js';
import { runPresetRegexExclusive, suspendedPresetRule } from '../state/preset-regex-activation.js';
import {
  PRESET_SOURCE_SCHEMA_VERSION,
  deletePresetSource,
  writePresetSource,
  type PresetSourceStorageLike,
} from '../state/preset-source-store.js';

export interface RealmBackendLog {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface RealmBackendDeps {
  readonly importPreparedCard: (prepared: PreparedCard, fileName: string, userId: string) => Promise<void>;
  readonly send: (msg: RealmBackendToFrontend, userId: string | undefined) => void;
  readonly log: RealmBackendLog;
  readonly importCardFromBytes: (bytes: Uint8Array, fileName: string, userId: string) => Promise<void>;
  readonly createPreset?: (input: UserPresetCreateDTO, userId?: string) => Promise<UserPresetDTO>;
  /** Removes a preset whose regex rules did not all install. */
  readonly deletePreset: (presetId: string, userId: string) => Promise<boolean>;
  /** Rewrites imported preset display labels; absent when the host cannot generate. */
  readonly translatePresetLabels?: (
    preset: UserPresetCreateDTO,
    opts: { readonly connectionId: string; readonly userId: string },
  ) => Promise<UserPresetCreateDTO>;
  /** Global regex surface the imported preset's rules are created through. */
  readonly regexApi: Pick<SpindleAPI['regex_scripts'], 'create' | 'delete'>;
  readonly supportsOwnedPresets?: () => boolean;
  readonly presetSourceStorage?: PresetSourceStorageLike;
  readonly notifyImportProgress?: (progress: { type: 'import_progress'; phase: string; message: string; fraction: number | null; error?: string | null }, userId?: string) => void;
  readonly toast?: (msg: string, kind?: 'info' | 'error' | 'warning' | 'success') => void;
}

/** A preset whose regex rules cannot all be installed is not imported. */
export class PresetRegexImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PresetRegexImportError';
  }
}

export interface PresetImportOptions {
  /** Set when the user opted into label translation for this import. */
  readonly labelTranslation?: { readonly connectionId: string };
}

export interface RealmBackendHandle {
  importFile(source: SpindleFileSource, fileName: string, userId: string, opts?: PresetImportOptions): Promise<void>;
  handle(msg: RealmFrontendToBackend, userId: string | undefined): Promise<void>;
  importAnyFormat(bytes: Uint8Array, fileName: string, userId: string, opts?: PresetImportOptions): Promise<void>;
}

export function isRealmFrontendMessage(msg: { type: string }): msg is RealmFrontendToBackend {
  return msg.type === 'realm_search' || msg.type === 'realm_info' || msg.type === 'realm_download';
}

export function setupRealmBackend(deps: RealmBackendDeps): RealmBackendHandle {
  const { send, log, importCardFromBytes } = deps;

  async function handle(msg: RealmFrontendToBackend, userId: string | undefined): Promise<void> {
    switch (msg.type) {
      case 'realm_search': {
        log.info(
          `realm_search: req=${msg.requestId} q=${JSON.stringify(msg.search)} page=${msg.page} sort=${msg.sort} nsfw=${msg.nsfw}`,
        );
        try {
          const r = await searchRealm({
            search: msg.search,
            page: msg.page,
            nsfw: msg.nsfw,
            sort: msg.sort,
          });
          log.info(`realm_search: req=${msg.requestId} -> cards=${r.cards.length}`);
          send({
            type: 'realm_search_result',
            requestId: msg.requestId,
            ok: true,
            cards: r.cards,
            ...(r.additionalHTML !== undefined ? { additionalHTML: r.additionalHTML } : {}),
          }, userId);
        } catch (err) {
          const error = errMessage(err);
          log.warn(`realm_search failed req=${msg.requestId}: ${error}`);
          send({
            type: 'realm_search_result',
            requestId: msg.requestId,
            ok: false,
            cards: [],
            error,
          }, userId);
        }
        break;
      }
      case 'realm_info': {
        log.info(`realm_info: req=${msg.requestId} id=${msg.id}`);
        try {
          const info = await getRealmInfo(msg.id);
          send({ type: 'realm_info_result', requestId: msg.requestId, ok: true, info }, userId);
        } catch (err) {
          const error = errMessage(err);
          log.warn(`realm_info failed req=${msg.requestId}: ${error}`);
          send({ type: 'realm_info_result', requestId: msg.requestId, ok: false, error }, userId);
        }
        break;
      }
      case 'realm_download': {
        log.info(`realm_download: req=${msg.requestId} id=${msg.id}`);
        if (userId === undefined) {
          send({
            type: 'realm_download_started',
            requestId: msg.requestId,
            ok: false,
            id: msg.id,
            error: 'realm_download: no userId',
          }, userId);
          break;
        }
        try {
          const dl = await downloadRealmCard(msg.id, userId);
          try {
          log.info(
            `realm_download: req=${msg.requestId} id=${msg.id} contentType=${dl.contentType} bytes=${dl.file.size} file=${dl.fileName}`,
          );
          send({
            type: 'realm_download_started',
            requestId: msg.requestId,
            ok: true,
            id: msg.id,
            fileName: dl.fileName,
            contentType: dl.contentType,
            bytes: dl.file.size,
          }, userId);
          await importFile({ fileId: dl.file.fileId }, dl.fileName, userId);
          } finally { await spindle.files.delete(dl.file.fileId, userId); }
        } catch (err) {
          const error = errMessage(err);
          log.error(`realm_download failed req=${msg.requestId} id=${msg.id}: ${error}`);
          send({
            type: 'realm_download_started',
            requestId: msg.requestId,
            ok: false,
            id: msg.id,
            error,
          }, userId);
        }
        break;
      }
    }
  }

    async function importPresetFromBytes(
      bytes: Uint8Array,
      fileName: string,
      userId: string,
      opts?: PresetImportOptions,
    ): Promise<void> {
    log.info(`importPresetFromBytes: decoding preset from ${fileName} (${bytes.byteLength} bytes)`);
    deps.notifyImportProgress?.({ type: 'import_progress', phase: 'decoding', message: `Decoding preset ${fileName}`, fraction: 0.2, error: null }, userId);
    const raw = await decodeRisuPreset(bytes, fileName);
    deps.notifyImportProgress?.({ type: 'import_progress', phase: 'translating', message: `Translating preset ${raw.name || fileName}`, fraction: 0.5, error: null }, userId);
    const owned = deps.supportsOwnedPresets?.() === true;
    const captureSource = deps.presetSourceStorage !== undefined;
    const { preset: translatedPreset, regexScripts, skippedRegex, sourceSha256 } = translateRisuPreset(
      raw,
      fileName,
      { owned, sourceCaptured: captureSource },
    );
    if (skippedRegex.length > 0) {
      // Risu's processScriptFull runs @@emo and @@inject against the open character, which a preset row cannot reach.
      failPresetRegexImport(translatedPreset.name, skippedRegex.map((s) =>
        `rule ${s.index + 1} "${s.script.comment ?? ''}" uses @@${s.action}, which LumiRealm cannot run from a preset`), userId);
    }
    const presetInput = opts?.labelTranslation === undefined
      ? translatedPreset
      : await translateImportedPresetLabels(translatedPreset, opts.labelTranslation.connectionId, userId);

    if (!deps.createPreset) {
      throw new Error('Host preset creation is unavailable');
    }

    deps.notifyImportProgress?.({ type: 'import_progress', phase: 'saving_payload', message: `Saving preset to Lumiverse`, fraction: 0.8, error: null }, userId);
    const created = await deps.createPreset(presetInput, userId);
    log.info(`importPresetFromBytes: created preset id=${created.id} name="${created.name}" mode=${owned ? 'owned-verbatim' : 'legacy-translated'}`);

    if (deps.presetSourceStorage) {
      try {
        await writePresetSource(deps.presetSourceStorage, userId, {
          schema_version: PRESET_SOURCE_SCHEMA_VERSION,
          preset_id: created.id,
          filename: fileName,
          imported_at: Date.now(),
          source_sha256: sourceSha256,
          raw,
        });
      } catch (err) {
        return rollbackPreset(created, userId, [`saving the preset source failed: ${errMessage(err)}`]);
      }
    }

    await runPresetRegexExclusive(userId, () => installPresetRegex(created, regexScripts, userId));

    deps.toast?.(`Preset "${created.name}" imported (${created.prompt_order?.length ?? 0} blocks${regexScripts.length > 0 ? `, ${regexScripts.length} regex` : ''})`, 'success');
    deps.notifyImportProgress?.({ type: 'import_progress', phase: 'done', message: `Preset "${created.name}" imported successfully`, fraction: 1.0, error: null }, userId);
  }

  /** Creates the preset's regex rules bound to it; when any rule does not install, removes the preset and throws. */
  async function installPresetRegex(
    preset: UserPresetDTO,
    rules: readonly RegexScriptCreateDTO[],
    userId: string,
  ): Promise<void> {
    const failures: string[] = [];
    const unboundIds: string[] = [];
    for (const rule of rules) {
      // A preset-bound row is deleted by the host together with its preset. The pinned 0.6.25 types predate this create-only field.
      const input: RegexScriptCreateDTO & { readonly preset_id: string } = { ...suspendedPresetRule(rule), preset_id: preset.id };
      try {
        const row: RegexScriptDTO & { readonly preset_id?: string | null } = await deps.regexApi.create(input, userId);
        if (row.preset_id !== preset.id) {
          unboundIds.push(row.id);
          failures.push(`"${rule.name}" was stored without its preset link, which this Lumiverse version does not support`);
        }
      } catch (err) {
        failures.push(`"${rule.name}": ${errMessage(err)}`);
      }
    }
    if (failures.length === 0) return;
    return rollbackPreset(preset, userId, failures, unboundIds);
  }

  async function rollbackPreset(
    preset: UserPresetDTO, userId: string, failures: string[], unboundIds: readonly string[] = [],
  ): Promise<never> {
    // The host cascades only bound rules, so a failed unbound delete must not block the others.
    for (const id of unboundIds) {
      try {
        if (!await deps.regexApi.delete(id, userId)) failures.push(`could not remove unbound rule ${id}`);
      } catch (err) {
        failures.push(`removing unbound rule ${id} failed: ${errMessage(err)}`);
      }
    }
    try {
      if (!await deps.deletePreset(preset.id, userId)) failures.push('could not remove the partial preset');
      else if (deps.presetSourceStorage) await deletePresetSource(deps.presetSourceStorage, userId, preset.id);
    } catch (err) {
      failures.push(`removing the partial import failed: ${errMessage(err)}`);
    }
    failPresetRegexImport(preset.name, failures, userId);
  }

  function failPresetRegexImport(presetName: string, failures: readonly string[], userId: string): never {
    const error = new PresetRegexImportError(`Preset "${presetName}" was not imported: ${failures.join('; ')}`);
    deps.notifyImportProgress?.({ type: 'import_progress', phase: 'error', message: error.message, fraction: null, error: error.message }, userId);
    throw error;
  }

  async function translateImportedPresetLabels(
    preset: UserPresetCreateDTO,
    connectionId: string,
    userId: string,
  ): Promise<UserPresetCreateDTO> {
    const translate = deps.translatePresetLabels;
    if (!translate) throw new Error('Preset label translation is unavailable on this host');
    deps.notifyImportProgress?.(
      { type: 'import_progress', phase: 'translating', message: 'Translating preset labels', fraction: 0.65, error: null },
      userId,
    );
    const translated = await translate(preset, { connectionId, userId });
    log.info(`importPresetFromBytes: translated preset labels via connection=${connectionId.slice(0, 8)}...`);
    return translated;
  }

  async function importAnyFormat(
    bytes: Uint8Array,
    fileName: string,
    userId: string,
    opts?: PresetImportOptions,
  ): Promise<void> {
    if (isRisuPresetBytes(bytes, fileName)) {
      await importPresetFromBytes(bytes, fileName, userId, opts);
      return;
    }
    let conv: ImportFormatConversion;
    try {
      conv = convertToCharx(bytes, fileName);
    } catch (err) {
      log.error(`importAnyFormat: format detection failed file=${fileName}: ${errMessage(err)}`);
      throw err;
    }
    for (const note of conv.notes) log.info(`importAnyFormat: ${note}`);
    if (!conv.synthesized) {
      await importCardFromBytes(bytes, fileName, userId);
      return;
    }
    log.info(
      `importAnyFormat: converted ${conv.originalFormat} → charx file=${fileName} → ${conv.fileName} bytes=${conv.bytes.byteLength}`,
    );
    await importCardFromBytes(conv.bytes, conv.fileName, userId);
  }

  async function importFile(source: SpindleFileSource, fileName: string, userId: string, opts?: PresetImportOptions): Promise<void> {
    const first = await spindle.files.readChunk(source, 0, userId);
    if (isRisuPresetBytes(first.data, fileName)) {
      const bytes = await readStagedBytes(spindle.files, source, userId, 64 * 1024 * 1024);
      await importPresetFromBytes(bytes, fileName, userId, opts);
    } else {
      await withStagedCard(spindle, source, fileName, userId, card => deps.importPreparedCard(card, fileName, userId));
    }
  }
  return { handle, importAnyFormat, importFile };
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}


