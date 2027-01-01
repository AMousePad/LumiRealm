import { expect, test } from 'bun:test';
import { createImportHandlers, type ImportHandlerDeps } from '../../src/handlers/import.js';
import type { HandlerCallCtx } from '../../src/handlers/types.js';
import { makeDeleteCardByChar, type DeleteCardDeps } from '../../src/state/settings/consent-modals.js';
import { clearLumirealm, type SpindleCharactersApi } from '../../src/state/characters/lumirealm-character.js';

test('removing a card reports an error when the host rejects the write', async () => {
  const api = { update: async () => { throw new Error('database is locked'); } } as unknown as SpindleCharactersApi;
  const log = { info: () => {}, warn: () => {} };
  const phases: string[] = [];
  const handlers = createImportHandlers({
    characterGet: async () => ({ name: 'Card' }),
    deleteCardByChar: makeDeleteCardByChar({
      clearLumirealm: (characterId: string, userId: string) => clearLumirealm(api, characterId, userId),
      activeCardByChat: new Map(), compiledByCharacter: new Map(), listCards: async () => [], pushCards: () => {}, log,
    } as unknown as DeleteCardDeps),
    emitOperationProgress: (_userId: string, _id: string, phase: string) => { phases.push(phase); },
    log, errMsg: String,
  } as unknown as ImportHandlerDeps);

  await handlers.delete_card({ type: 'delete_card', characterId: 'ch1' }, { userId: 'u1' } as HandlerCallCtx);

  expect(phases).toEqual(['started', 'error']);
});
