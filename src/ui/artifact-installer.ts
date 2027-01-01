import { hostCall } from '../host-services/client.js';
import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { recoverModuleRegexScriptIds } from '../state/modules/module-artifact-project.js';
import {
  planCardRegexCleanup,
  planModuleRegexCleanup,
  type RegexCleanupRow,
} from '../state/regex/regex-cleanup.js';

export interface ArtifactInstallerOptions {
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

/** Regex and world book rows only the page session can verify and delete. Returns whether the message was one of these jobs. */
export function createArtifactInstaller(opts: ArtifactInstallerOptions): (msg: BackendToFrontend) => boolean {
  const { sendToBackend, log } = opts;

  async function listAllRegexRows(query: string): Promise<RegexCleanupRow[]> {
    const params = new URLSearchParams(query);
    const characterId = params.get('character_id');
    const rows: RegexCleanupRow[] = [];
    let total = 0;
    do {
      const page = await hostCall('regex.list', {
        scope: characterId ? 'character' : 'global',
        ...(characterId ? { scopeId: characterId } : {}),
        limit: 200, offset: rows.length,
      });
      rows.push(...page.data);
      total = page.total;
      if (page.data.length === 0) break;
    } while (rows.length < total);
    return rows;
  }

  /** A lower count only means that another tab was faster, because the host throws when it may not delete a row. */
  async function deleteRegexRows(ids: readonly string[]): Promise<void> {
    const count = await hostCall('regex.delete', { ids: [...ids] });
    log.info(`artifacts: deleted ${count}/${ids.length} regex row(s)`);
  }

  // Verify replacement ownership before deleting superseded rows.
  async function onInstallRegexScripts(
    msg: Extract<BackendToFrontend, { type: 'install_regex_scripts' }>,
  ): Promise<void> {
    log.info(`artifacts: install_regex_scripts characterId=${msg.characterId} name=${msg.characterName} count=${msg.scripts.length}`);
    // Empty arrays are intentional: a verified empty replacement set removes
    // stale card rows after the ownership phase succeeds.
    const sampleDisplay = msg.scripts.find((s) => s.target === 'display');
    if (sampleDisplay) {
      log.info(
        `artifacts: first display rule name=${sampleDisplay.name} ` +
          `scope=${sampleDisplay.scope} scope_id=${sampleDisplay.scope_id} ` +
          `sub_macros=${sampleDisplay.substitute_macros} find=${JSON.stringify(sampleDisplay.find_regex).slice(0, 100)} ` +
          `replace[0..400]=${JSON.stringify(sampleDisplay.replace_string).slice(0, 400)}`,
      );
    }
    let replacementVerified = false;
    let cleanupCompleted = !msg.cleanupStale;
    try {
      const rows = await listAllRegexRows(
        `scope=character&character_id=${encodeURIComponent(msg.characterId)}`,
      );
      const plan = planCardRegexCleanup(rows, msg.characterId, msg.scripts);
      if (!plan.verified) throw new Error('replacement rows could not be verified');
      replacementVerified = true;
      if (msg.cleanupStale) {
        if (plan.staleIds.length > 0) {
          await deleteRegexRows(plan.staleIds);
          log.info(`artifacts: removed ${plan.staleIds.length} verified stale card regex row(s) char=${msg.characterId}`);
        }
        cleanupCompleted = true;
      }
    } catch (err) {
      log.warn(`artifacts: post-install verification or stale cleanup failed; existing rows were kept`, err);
    }
    if (msg.requestId) {
      sendToBackend({
        type: 'regex_scripts_installed',
        requestId: msg.requestId,
        ok: replacementVerified,
        cleanupCompleted,
      });
    }
  }

  async function cleanupCharacterArtifacts(characterId: string, worldBookIds: readonly string[]): Promise<void> {
    try {
      const rows = await listAllRegexRows(`scope=character&character_id=${encodeURIComponent(characterId)}`);
      const ids = rows.filter(row => row.scope === 'character' && row.scope_id === characterId).map(row => row.id);
      if (ids.length) await deleteRegexRows(ids);
    } catch (error) { log.warn('Character regex cleanup failed', error); }
    for (const id of worldBookIds) {
      try { await hostCall('worldbook.delete', { id }); }
      catch (error) { log.warn(`World book cleanup failed id=${id}`, error); }
    }
  }

  // Replies with resource ids retained for detach.
  async function installModuleArtifacts(
    msg: Extract<BackendToFrontend, { type: 'install_module_artifacts' }>,
  ): Promise<void> {
    log.info(
      `artifacts.installModuleArtifacts: char=${msg.characterId} module=${msg.moduleId} ` +
        `regexScripts=${msg.regexScripts.length}`,
    );
    const worldBookId: string | null = null;
    const regexScriptIds: string[] = [];

    let regexInstallOk = msg.cleanupStale;
    let cleanupCompleted = !msg.cleanupStale;
    let liveRows: RegexCleanupRow[] = [];
    if (regexInstallOk) {
      try {
        const listQuery = msg.characterId === null
          ? 'scope=global'
          : `scope=character&character_id=${encodeURIComponent(msg.characterId)}`;
        liveRows = await listAllRegexRows(listQuery);

        if (msg.cleanupStale) {
          const plan = planModuleRegexCleanup(liveRows, msg.moduleId, msg.regexScripts);
          if (!plan.verified) throw new Error('replacement rows could not be verified');
          if (plan.staleIds.length > 0) {
            await deleteRegexRows(plan.staleIds);
            const stale = new Set(plan.staleIds);
            liveRows = liveRows.filter((row) => !stale.has(row.id));
          }
          cleanupCompleted = true;
        }

        const recovered = recoverModuleRegexScriptIds(
          msg.moduleId,
          msg.regexScripts,
          liveRows,
        );
        regexScriptIds.push(...recovered.ids);
        if (!recovered.exact) {
          regexInstallOk = false;
          log.warn(
            `artifacts.installModuleArtifacts: could not verify one live row per source rule ` +
              `for module=${msg.moduleId}; previous tracking is preserved`,
          );
        }
      } catch (err) {
        regexInstallOk = false;
        log.warn(`artifacts.installModuleArtifacts: verification/cleanup failed; existing rows were kept`, err);
      }
    }

    sendToBackend({
      type: 'module_artifacts_installed',
      ...(msg.requestId ? { requestId: msg.requestId } : {}),
      characterId: msg.characterId,
      moduleId: msg.moduleId,
      worldBookId,
      regexScriptIds,
      ok: regexInstallOk,
      cleanupCompleted,
    });
  }

  async function uninstallModuleArtifacts(
    msg: Extract<BackendToFrontend, { type: 'uninstall_module_artifacts' }>,
  ): Promise<void> {
    log.info(
      `artifacts.uninstallModuleArtifacts: char=${msg.characterId} module=${msg.moduleId} ` +
        `worldBookId=${msg.worldBookId ?? 'null'} regex=${msg.regexScriptIds.length}`,
    );
    let ok = true;
    if (msg.worldBookId && msg.characterId !== null) {
      try {
        const character = await hostCall('character.get', { id: msg.characterId });
        if (character?.world_book_ids?.includes(msg.worldBookId)) {
          await hostCall('character.linkBooks', { id: msg.characterId,
            worldBookIds: character.world_book_ids.filter(id => id !== msg.worldBookId) });
        }
        await hostCall('worldbook.delete', { id: msg.worldBookId });
      } catch (error) { ok = false; log.warn('Module world book removal failed', error); }
    }
    try {
      const query = msg.characterId === null ? 'scope=global' : `scope=character&character_id=${encodeURIComponent(msg.characterId)}`;
      const rows = await listAllRegexRows(query);
      const ids = new Set(msg.regexScriptIds);
      for (const row of rows) {
        const metadata = row.metadata?._risu as { module_id?: string } | undefined;
        if (row.scope === (msg.characterId === null ? 'global' : 'character')
            && (msg.characterId === null || row.scope_id === msg.characterId)
            && metadata?.module_id === msg.moduleId) ids.add(row.id);
      }
      if (ids.size) await deleteRegexRows([...ids]);
    } catch (error) { ok = false; log.warn('Module regex removal failed', error); }

    sendToBackend({
      type: 'module_artifacts_uninstalled',
      characterId: msg.characterId,
      moduleId: msg.moduleId,
      ok,
    });
  }

  async function deleteRepairRegexRows(
    msg: Extract<BackendToFrontend, { type: 'delete_repair_regex_rows' }>,
  ): Promise<void> {
    let deleted = 0;
    let ok = false;
    try {
      const count = await hostCall('regex.delete', { ids: [...msg.ids] });
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
        throw new Error('bulk-delete returned an invalid count');
      }
      deleted = count;
      ok = true;
      log.info(`artifacts: repair regex cleanup deleted=${deleted}/${msg.ids.length}`);
    } catch (error) {
      log.warn(`artifacts: repair regex cleanup failed: ${String(error)}`);
    }
    sendToBackend({
      type: 'repair_regex_rows_deleted',
      requestId: msg.requestId,
      deleted,
      ok,
    });
  }

  return (msg) => {
    switch (msg.type) {
      case 'cleanup_character_artifacts': void cleanupCharacterArtifacts(msg.characterId, msg.worldBookIds); return true;
      case 'install_module_artifacts': void installModuleArtifacts(msg); return true;
      case 'uninstall_module_artifacts': void uninstallModuleArtifacts(msg); return true;
      case 'install_regex_scripts': void onInstallRegexScripts(msg); return true;
      case 'delete_repair_regex_rows': void deleteRepairRegexRows(msg); return true;
      default: return false;
    }
  };
}
