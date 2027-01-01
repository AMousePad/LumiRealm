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
    let dropped = false;
    for (const [uid, owned] of promptRegexOwnedByUser) {
      if (owned === chatId) {
        promptRegexOwnedByUser.delete(uid);
        dropped = true;
      }
    }
    if (dropped) syncPromptRegexOwnedChats();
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
  ): void {
    try {
      send({ type: 'set_active_chat', chatId: activeChatId, characterId: activeCharacterId }, userId);
    } catch (err) {
      log.warn(`sendSetActiveChat: ${(err as Error).message}`);
    }
    if (activeCharacterId !== null) void touchCharacterRecency(activeCharacterId, userId);
    if (userId !== undefined) {
      const nowOwned = activeChatId !== null;
      const prevOwned = promptRegexOwnedByUser.get(userId);
      if (nowOwned) {
        if (prevOwned !== activeChatId) {
          promptRegexOwnedByUser.set(userId, activeChatId!);
          // Prove the killable runner can spawn BEFORE relying on the host-skip we just
          // declared. The skip is now in effect; if the runner can't come up, the inline
          // pass can't run and the prompt would ship un-regex'd, so drop the claim (the host
          // resumes its own pass). Fire-and-forget — chat-open must not block on spawn.
          const claimedChat = activeChatId!;
          const claimingUser = userId;
          void deps.warmUpPromptRegexRunner(claimingUser).then((ok) => {
            if (ok) return;
            if (promptRegexOwnedByUser.get(claimingUser) !== claimedChat) return;
            log.error(
              `prompt-regex: runner warm-up failed for chat=${claimedChat}; dropping ownership so the host resumes its own prompt-regex pass.`,
            );
            promptRegexOwnedByUser.delete(claimingUser);
            syncPromptRegexOwnedChats();
          });
        }
      } else if (prevOwned !== undefined) {
        promptRegexOwnedByUser.delete(userId);
      }
      syncPromptRegexOwnedChats();
    }
  }

  return { sendSetActiveChat, dropPromptRegexOwnershipForChat, isPromptRegexOwnedChat };
}

export function setChatStyleMode(chatId: string, mode: 'bounded' | 'extension-relaxed', userId: string | undefined): void {
  spindle.chat.setStyleMode(chatId, mode, userId).catch((err: unknown) => {
    log.warn(`setChatStyleMode chat=${chatId} mode=${mode}: ${errMsg(err)}`);
  });
}
