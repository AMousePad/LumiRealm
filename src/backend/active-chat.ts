declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import { errMsg } from '../util/coerce.js';
import { touchCharacterRecency } from './cards.js';
import { log } from './log.js';
import { send } from './messaging.js';

export interface ActiveChatDeps {
  readonly warmUpPromptRegexRunner: (userId: string) => Promise<boolean>;
}

export function createActiveChat(deps: ActiveChatDeps) {
  const promptRegexOwnedByUser = new Map<string, string>();
  const openChatByUser = new Map<string, { readonly chatId: string; readonly hasCard: boolean }>();
  const risuPresetUsers = new Set<string>();
  let promptRegexOwnedSnapshot = '';

  function syncPromptRegexOwnedChats(): void {
    const owned = new Set<string>();
    for (const chatId of promptRegexOwnedByUser.values()) owned.add(chatId);
    const next = [...owned].sort().join(' ');
    if (next === promptRegexOwnedSnapshot) return;
    promptRegexOwnedSnapshot = next;
    const api = spindle.promptRegex;
    try {
      api.setOwnedChats([...owned]);
    } catch (err) {
      log.warn(`syncPromptRegexOwnedChats: ${(err as Error).message}`);
    }
  }

  function dropPromptRegexOwnershipForChat(chatId: string): void {
    for (const [userId, open] of openChatByUser) {
      if (open.chatId !== chatId) continue;
      openChatByUser.set(userId, { chatId, hasCard: false });
      updatePromptRegexOwnership(userId);
    }
  }

  // The host runs preset rules on prompt blocks too, so a Risu preset needs its own pass on any open chat.
  function updatePromptRegexOwnership(userId: string): void {
    const open = openChatByUser.get(userId);
    const chatId = open && (open.hasCard || risuPresetUsers.has(userId)) ? open.chatId : undefined;
    if (chatId === undefined) {
      promptRegexOwnedByUser.delete(userId);
    } else if (promptRegexOwnedByUser.get(userId) !== chatId) {
      promptRegexOwnedByUser.set(userId, chatId);
      void deps.warmUpPromptRegexRunner(userId).then((ok) => {
        if (ok || promptRegexOwnedByUser.get(userId) !== chatId) return;
        log.error(
          `prompt-regex: runner warm-up failed for chat=${chatId}; dropping ownership so the host resumes its own prompt-regex pass.`,
        );
        promptRegexOwnedByUser.delete(userId);
        syncPromptRegexOwnedChats();
      });
    }
    syncPromptRegexOwnedChats();
  }

  function setRisuPresetActive(userId: string, active: boolean): void {
    if (active) risuPresetUsers.add(userId);
    else risuPresetUsers.delete(userId);
    updatePromptRegexOwnership(userId);
  }

  function isPromptRegexOwnedChat(chatId: string): boolean {
    for (const owned of promptRegexOwnedByUser.values()) {
      if (owned === chatId) return true;
    }
    return false;
  }

  function sendSetActiveChat(
    activeChatId: string | null,
    activeCharacterId: string | null,
    userId: string | undefined,
    openChatId: string | null = activeChatId,
  ): void {
    try {
      send({ type: 'set_active_chat', chatId: activeChatId, characterId: activeCharacterId }, userId);
    } catch (err) {
      log.warn(`sendSetActiveChat: ${(err as Error).message}`);
    }
    if (activeCharacterId !== null) void touchCharacterRecency(activeCharacterId, userId);
    if (userId === undefined) return;
    if (openChatId === null) openChatByUser.delete(userId);
    else openChatByUser.set(userId, { chatId: openChatId, hasCard: activeChatId !== null });
    updatePromptRegexOwnership(userId);
  }

  return { sendSetActiveChat, dropPromptRegexOwnershipForChat, isPromptRegexOwnedChat, setRisuPresetActive };
}

export function setChatStyleMode(chatId: string, mode: 'bounded' | 'extension-relaxed', userId: string | undefined): void {
  spindle.chat.setStyleMode(chatId, mode, userId).catch((err: unknown) => {
    log.warn(`setChatStyleMode chat=${chatId} mode=${mode}: ${errMsg(err)}`);
  });
}
