declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import type { LumirealmCharacterData } from '../core/payload/types.js';
import type { UserStorageLike } from '../payload/installer.js';
import {
  clearLumirealm,
  listLumirealmCharacters,
  readLumirealm,
  updateLumirealm,
  writeLumirealm,
  type SpindleCharactersApi,
} from '../state/characters/lumirealm-character.js';
import {
  appendImageIdsToJournal,
  clearImageJournal,
  listImageJournalCharacterIds,
  readImageJournalFile,
  type JournalStorage,
} from '../state/images/image-journal.js';
import {
  appendModuleImageIdsToJournal,
  clearModuleImageJournal,
  listModuleImageJournalIds,
  readModuleImageJournalFile,
} from '../state/images/module-image-journal.js';
import {
  deleteModule,
  listModules,
  readEnvelope,
  readGlobalModuleArtifacts,
  readGlobalModuleIds,
  writeEnvelope,
  writeGlobalModuleArtifacts,
  writeGlobalModuleIds,
  type ModuleEnvelope,
  type UserStorageLike as ModuleStorage,
} from '../state/modules/modules-store.js';

// The host types these surfaces more narrowly than the stores that read them.
export const userStorage = (): UserStorageLike => spindle.userStorage as unknown as UserStorageLike;
export const journalStorage = (): JournalStorage => spindle.userStorage as unknown as JournalStorage;
export const moduleStorage = (): ModuleStorage => spindle.userStorage as unknown as ModuleStorage;
export const charactersApi = (): SpindleCharactersApi => spindle.characters as unknown as SpindleCharactersApi;

export const characterStore = {
  read: (characterId: string, userId: string | undefined) => readLumirealm(charactersApi(), characterId, userId),
  write: (characterId: string, data: LumirealmCharacterData, userId: string | undefined) =>
    writeLumirealm(charactersApi(), characterId, data, userId),
  update: (
    characterId: string,
    userId: string | undefined,
    mutate: (current: LumirealmCharacterData) => LumirealmCharacterData,
  ) => updateLumirealm(charactersApi(), characterId, userId, mutate),
  clear: (characterId: string, userId: string | undefined) => clearLumirealm(charactersApi(), characterId, userId),
  list: (userId: string) => listLumirealmCharacters(charactersApi(), userId, { paginate: true }),
};

export const moduleStore = {
  read: (userId: string, moduleId: string) => readEnvelope(moduleStorage(), userId, moduleId),
  write: async (userId: string, envelope: ModuleEnvelope): Promise<void> => {
    await writeEnvelope(moduleStorage(), userId, envelope);
  },
  list: (userId: string) => listModules(moduleStorage(), userId),
  delete: (userId: string, moduleId: string) => deleteModule(moduleStorage(), userId, moduleId),
  readGlobalIds: (userId: string) => readGlobalModuleIds(moduleStorage(), userId),
  writeGlobalIds: (userId: string, moduleIds: readonly string[]) =>
    writeGlobalModuleIds(moduleStorage(), userId, moduleIds),
  readGlobalArtifacts: (userId: string, moduleId: string) =>
    readGlobalModuleArtifacts(moduleStorage(), userId, moduleId),
  writeGlobalArtifacts: (
    userId: string,
    moduleId: string,
    artifacts: Parameters<typeof writeGlobalModuleArtifacts>[3],
  ) => writeGlobalModuleArtifacts(moduleStorage(), userId, moduleId, artifacts),
};

export const characterJournal = {
  read: (userId: string, characterId: string) => readImageJournalFile(journalStorage(), userId, characterId),
  append: (userId: string, characterId: string, ids: readonly string[]) =>
    appendImageIdsToJournal(journalStorage(), userId, characterId, ids),
  clear: (userId: string, characterId: string) => clearImageJournal(journalStorage(), userId, characterId),
  list: (userId: string) => listImageJournalCharacterIds(journalStorage(), userId),
};

export const moduleJournal = {
  read: (userId: string, moduleId: string) => readModuleImageJournalFile(journalStorage(), userId, moduleId),
  append: (userId: string, moduleId: string, ids: readonly string[]) =>
    appendModuleImageIdsToJournal(journalStorage(), userId, moduleId, ids),
  clear: (userId: string, moduleId: string) => clearModuleImageJournal(journalStorage(), userId, moduleId),
  list: (userId: string) => listModuleImageJournalIds(journalStorage(), userId),
};
