import { expect, test } from 'bun:test';
import { createApplySvgRasterIndex, type ApplySvgRasterIndexDeps } from '../../../src/boot/svg-raster-apply.js';
import type { ActiveCard } from '../../../src/interpreter/dispatch.js';
import { createCharacterModuleAttach, type CharacterModuleAttachDeps } from '../../../src/state/modules/character-module-attach.js';

const card = { ownerUserId: 'u1', card: { character_id: 'ch1' } } as unknown as ActiveCard;

function harness(reloads: boolean) {
  const activeCardByChat = new Map([['open', card], ['background', card]]);
  const released: string[] = [];
  const shared = {
    activeCardByChat,
    ensureActiveCardForChat: async () => reloads ? card : null,
    onActiveChatEvicted: (chatId: string) => { released.push(chatId); },
    refreshBgHtml: async () => {}, send: () => {}, log: { info: () => {}, warn: () => {} }, errMsg: String,
  };
  return { shared, released };
}

test.each([[true, ['background']], [false, ['background', 'open']]])(
  'an edited card releases the open chat only when it cannot reload (reloads=%s)', async (reloads, expected) => {
    const { shared, released } = harness(reloads);
    const attach = createCharacterModuleAttach({
      ...shared, invalidatePending: () => {}, compiledByCharacter: new Map(), lastSentBgHtmlByChat: new Map(),
      variableState: { clearChat: () => {} }, toggleState: { clearChat: () => {} },
      refreshToggleDefinitions: async () => {}, refreshVariables: async () => {}, visibleChatForUser: () => 'open',
    } as unknown as CharacterModuleAttachDeps);

    attach.invalidateActiveForCharacter('ch1', 'u1');
    await Bun.sleep(0);

    expect(released.sort()).toEqual(expected);
  });

test.each([[true, []], [false, ['background', 'open']]])(
  'applying rasterized images keeps reloaded chats (reloads=%s)', async (reloads, expected) => {
    const { shared, released } = harness(reloads);
    const apply = createApplySvgRasterIndex({
      ...shared, invalidateMacroInterceptorForChat: () => {}, appendImageIdsToJournal: async () => {},
      updateLumirealm: async () => ({}),
    } as unknown as ApplySvgRasterIndexDeps);

    await apply({ characterId: 'ch1', imageIdByMarker: {}, userId: 'u1' });

    expect(released.sort()).toEqual(expected);
  });
