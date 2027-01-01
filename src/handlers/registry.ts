import { completeRegexDelete, completeRegexInstall } from '../migrations/install-coordinator.js';
import { createAssetsHandlers, type AssetsHandlerDeps } from './assets.js';
import { createConnectionsHandlers, type ConnectionsHandlerDeps } from './connections.js';
import { createConsentHandlers, type ConsentHandlerDeps } from './consent.js';
import { createDispatchHandlers, type DispatchHandlerDeps } from './dispatch.js';
import { createDisplayWritebackHandlers } from './display-writeback.js';
import { createExportHandlers, type ExportHandlerDeps } from './export.js';
import { createImportTextHandlers, type ImportTextHandlerDeps } from './import-text.js';
import { createImportHandlers, type ImportHandlerDeps } from './import.js';
import { createLogHandlers, type LogHandlerDeps } from './log.js';
import { createLorebookHandlers, type LorebookHandlerDeps } from './lorebook.js';
import { createModuleHandlers, type ModuleHandlerDeps } from './module.js';
import { createOrphanHandlers, type OrphanHandlerDeps } from './orphan.js';
import { createRegexHandlers, type RegexHandlerDeps } from './regex.js';
import { createRepairHandlers, type RepairHandlerDeps } from './repair.js';
import { createScreenHandlers, type ScreenHandlerDeps } from './screen.js';
import { createSettingsHandlers, type SettingsHandlerDeps } from './settings.js';
import { createTogglesHandlers, type TogglesHandlerDeps } from './toggles.js';
import { createTranslationsHandlers, type TranslationsHandlerDeps } from './translations.js';
import type { HandlerRegistry } from './types.js';
import { createVariablesHandlers, type VariablesHandlerDeps } from './variables.js';
import { createViewerHandlers, type ViewerHandlerDeps } from './viewer.js';

// Every handler group draws from one service set, so a name means the same
// service in all of them.
export type HandlerDeps =
  & AssetsHandlerDeps
  & ConnectionsHandlerDeps
  & ConsentHandlerDeps
  & DispatchHandlerDeps
  & ExportHandlerDeps
  & ImportHandlerDeps
  & ImportTextHandlerDeps
  & LogHandlerDeps
  & LorebookHandlerDeps
  & ModuleHandlerDeps
  & OrphanHandlerDeps
  & RegexHandlerDeps
  & RepairHandlerDeps
  & ScreenHandlerDeps
  & SettingsHandlerDeps
  & TogglesHandlerDeps
  & TranslationsHandlerDeps
  & VariablesHandlerDeps
  & ViewerHandlerDeps
  & { readonly applyActivePreset: (userId: string, presetId: string | null) => Promise<void> };

export function createHandlerRegistry(deps: HandlerDeps): HandlerRegistry {
  return {
    ...createImportHandlers(deps),
    ...createConsentHandlers(deps),
    ...createDispatchHandlers(deps),
    ...createVariablesHandlers(deps),
    ...createSettingsHandlers(deps),
    ...createTranslationsHandlers(deps),
    ...createConnectionsHandlers(deps),
    ...createTogglesHandlers(deps),
    ...createModuleHandlers(deps),
    ...createExportHandlers(deps),
    ...createAssetsHandlers(deps),
    ...createViewerHandlers(deps),
    ...createLorebookHandlers(deps),
    ...createRegexHandlers(deps),
    ...createImportTextHandlers(deps),
    ...createScreenHandlers(deps),
    ...createLogHandlers(deps),
    ...createOrphanHandlers(deps),
    ...createRepairHandlers(deps),
    ...createDisplayWritebackHandlers(),
    regex_scripts_installed: async (msg, ctx) => {
      completeRegexInstall(msg.requestId, ctx.userId, {
        ok: msg.ok,
        cleanupCompleted: msg.cleanupCompleted,
      });
    },
    repair_regex_rows_deleted: async (msg, ctx) => {
      completeRegexDelete(msg.requestId, ctx.userId, {
        ok: msg.ok,
        deleted: msg.deleted,
      });
    },
    active_preset: async (msg, ctx) => {
      await deps.applyActivePreset(ctx.userId, msg.presetId);
    },
  };
}
