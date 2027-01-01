import type { RegexScriptCreateDTO, RegexScriptDTO, SpindleAPI, UserPresetDTO } from 'lumiverse-spindle-types';
import { isLegacyRisuPreset, isOwnedVerbatimPreset } from '../core/preset/owned-metadata.js';
import { upgradePresetFromBytes, type PresetMigrationDeps } from '../migrations/preset.js';
import { suspendedPresetRule } from '../state/regex/preset-regex-activation.js';
import { markLegacyPresetWarned, type PresetWarningStorageLike } from '../state/presets/legacy-preset-warnings.js';
import type { Handler, HandlerCallCtx } from './types.js';

export interface PresetsHandlerDeps {
  readonly applyActivePreset: (userId: string, presetId: string | null) => Promise<void>;
  readonly setRisuPresetActive: (userId: string, active: boolean) => void;
  readonly presetMigration: PresetMigrationDeps;
  readonly presetWarningStorage: PresetWarningStorageLike;
  readonly presetRegexApi: Pick<SpindleAPI['regex_scripts'], 'list' | 'create'>;
  readonly getUpload: (uploadId: string, userId: string) => Promise<{ readonly data: Uint8Array } | null>;
  readonly deleteUpload: (uploadId: string, userId: string) => Promise<unknown>;
}

type PresetRule = RegexScriptDTO & { readonly preset_id?: string | null };

const PAGE_SIZE = 200;

async function readAll<T>(readPage: (offset: number) => Promise<{ readonly data: readonly T[] }>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data } = await readPage(rows.length);
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
}

export function createPresetsHandlers(deps: PresetsHandlerDeps): {
  readonly active_preset: Handler<'active_preset'>;
  readonly request_risu_presets: Handler<'request_risu_presets'>;
  readonly upgrade_preset_from_upload: Handler<'upgrade_preset_from_upload'>;
} {
  const { presetsApi } = deps.presetMigration;
  const activePresetByUser = new Map<string, string | null>();

  async function pushLegacyPresets(ctx: HandlerCallCtx): Promise<void> {
    const presets = await readAll((offset) => presetsApi.list({ limit: PAGE_SIZE, offset, userId: ctx.userId }));
    ctx.send({
      type: 'risu_presets_pushed',
      legacy: presets.filter((preset) => isLegacyRisuPreset(preset.metadata)).map(({ id, name }) => ({ id, name })),
    }, ctx.userId);
  }

  async function copyRules(from: UserPresetDTO, to: UserPresetDTO, userId: string): Promise<void> {
    const rules = await readAll<PresetRule>((offset) => deps.presetRegexApi.list({ scope: 'global', limit: PAGE_SIZE, offset, userId }));
    for (const rule of rules) {
      if (rule.preset_id !== from.id) continue;
      const { id, preset_id, created_at, updated_at, ...copy } = rule as PresetRule & { created_at?: unknown; updated_at?: unknown };
      const input: RegexScriptCreateDTO & { readonly preset_id: string } = {
        ...suspendedPresetRule(copy as RegexScriptCreateDTO), preset_id: to.id,
      };
      await deps.presetRegexApi.create(input, userId);
    }
  }

  return {
    active_preset: async (msg, ctx) => {
      activePresetByUser.set(ctx.userId, msg.presetId);
      await deps.applyActivePreset(ctx.userId, msg.presetId);
      const preset = msg.presetId ? await presetsApi.get(msg.presetId, ctx.userId) : null;
      if (activePresetByUser.get(ctx.userId) === msg.presetId) {
        deps.setRisuPresetActive(ctx.userId, isOwnedVerbatimPreset(preset?.metadata));
      }
      if (!preset || !isLegacyRisuPreset(preset.metadata)) return;
      if (await markLegacyPresetWarned(deps.presetWarningStorage, ctx.userId, preset.id)) {
        ctx.send({ type: 'notify_legacy_preset_needs_upgrade', presetId: preset.id, presetName: preset.name }, ctx.userId);
      }
    },
    request_risu_presets: (_msg, ctx) => pushLegacyPresets(ctx),
    upgrade_preset_from_upload: async ({ presetId, uploadId, fileName }, ctx) => {
      const report = (phase: 'saving_payload' | 'done' | 'error', message: string, fraction: number | null): void => {
        ctx.send({ type: 'import_progress', phase, message, fraction, importId: uploadId, ...(phase === 'error' ? { error: message } : {}) }, ctx.userId);
      };
      try {
        const upload = await deps.getUpload(uploadId, ctx.userId);
        if (!upload) throw new Error('The uploaded preset file was not found.');
        report('saving_payload', `Upgrading with ${fileName}`, null);
        const result = await upgradePresetFromBytes(deps.presetMigration, ctx.userId, presetId, upload.data, fileName, copyRules);
        if (activePresetByUser.get(ctx.userId) === presetId) deps.setRisuPresetActive(ctx.userId, true);
        ctx.log.info(
          `upgrade_preset_from_upload: preset=${presetId} blocks=${result.upgradedBlockCount} ` +
            `kept_edits=${result.preservedUserEdits.length} backup=${result.backupId}`,
        );
        const edits = result.preservedUserEdits.length ? ` Your edits were kept in: ${result.preservedUserEdits.join(', ')}.` : '';
        report('done', `Upgraded "${result.presetName}". The old version is saved as "${result.backupName}".${edits}`, 1);
      } catch (err) {
        ctx.log.error(`upgrade_preset_from_upload failed preset=${presetId}: ${ctx.errMsg(err)}`);
        report('error', ctx.errMsg(err), null);
      } finally {
        await deps.deleteUpload(uploadId, ctx.userId);
      }
      await pushLegacyPresets(ctx);
    },
  };
}
