import { setGlobalModuleIdsCache } from '../state/modules/global-modules-cache.js';
import type { WorldBookOps } from '../state/lorebook/world-book-ops.js';
import { log } from './log.js';
import { characterStore, moduleStore } from './stores.js';

export interface GlobalModulesDeps {
  readonly worldBookOps: Pick<
    WorldBookOps,
    'dispatchGlobalModuleArtifactInstall' | 'dispatchGlobalModuleArtifactUninstall'
  >;
  readonly invalidateActiveForCharacter: (characterId: string, userId: string) => void;
}

const NO_ARTIFACTS = { regexScriptIds: [], worldBookId: null };

export function createGlobalModules({ worldBookOps, invalidateActiveForCharacter }: GlobalModulesDeps) {
  async function setGlobalModules(moduleIds: readonly string[], userId: string): Promise<void> {
    const { applied, added, removed } = await moduleStore.writeGlobalIds(userId, moduleIds);
    setGlobalModuleIdsCache(userId, applied);

    // Teardown first: if a module is removed and re-added in one edit, the
    // stale rows must go before the new ones are recorded against it.
    for (const moduleId of removed) {
      const artifacts = await moduleStore.readGlobalArtifacts(userId, moduleId);
      await worldBookOps.dispatchGlobalModuleArtifactUninstall(moduleId, artifacts, userId);
      await moduleStore.writeGlobalArtifacts(userId, moduleId, NO_ARTIFACTS);
    }
    for (const moduleId of added) {
      const env = await moduleStore.read(userId, moduleId);
      if (!env) {
        log.warn(`set_global_modules: module ${moduleId} has no envelope, artifacts not installed`);
        continue;
      }
      const { worldBookId } = await worldBookOps.dispatchGlobalModuleArtifactInstall(env, userId);
      await moduleStore.writeGlobalArtifacts(userId, moduleId, { worldBookId });
    }

    const chars = await characterStore.list(userId);
    for (const c of chars) invalidateActiveForCharacter(c.character.id, userId);
    log.info(
      `set_global_modules: user=${userId} count=${applied.length} ` +
        `added=${added.length} removed=${removed.length} invalidated=${chars.length}`,
    );
  }

  async function deleteModuleFromStore(userId: string, moduleId: string): Promise<void> {
    const artifacts = await moduleStore.readGlobalArtifacts(userId, moduleId);
    if (artifacts.regexScriptIds.length > 0 || artifacts.worldBookId) {
      await worldBookOps.dispatchGlobalModuleArtifactUninstall(moduleId, artifacts, userId);
      await moduleStore.writeGlobalArtifacts(userId, moduleId, NO_ARTIFACTS);
    }
    await moduleStore.delete(userId, moduleId);
  }

  return { setGlobalModules, deleteModuleFromStore };
}
