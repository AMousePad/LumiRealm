import { errMsg } from '../util/coerce.js';
import { readCharacterRecency, touchRecency, writeCharacterRecency } from '../state/characters/character-recency.js';
import type { CardSummary } from '../types/messages.js';
import { log } from './log.js';
import { send } from './messaging.js';
import { characterStore, userStorage } from './stores.js';

export const TRANSLATE_TARGET_LANG = 'en';

export async function listCards(userId: string | undefined): Promise<readonly CardSummary[]> {
  const t0 = Date.now();
  log.debug(`listCards: start userId=${userId ?? '<none>'}`);
  if (userId === undefined) {
    log.info(`listCards: userId not yet captured, returning empty`);
    return [];
  }
  const entries = await characterStore.list(userId);
  const lang = TRANSLATE_TARGET_LANG;
  const recency = await readCharacterRecency(userStorage(), userId);
  const summaries: CardSummary[] = entries.map((e) => {
    const tx = e.data.translations?.[lang]?.name;
    const lastOpened = recency.seen[e.character.id];
    return {
      character_id: e.character.id,
      character_name: e.character.name,
      ...(tx !== undefined ? { translated_character_name: tx } : {}),
      translator_version: e.data.translator_version,
      uses_lua: e.data.payload.requires.lua,
      stored_at: e.data.imported_at,
      ...(lastOpened !== undefined ? { last_opened_at: lastOpened } : {}),
    };
  });
  // Recently opened first, then never-opened by import time. Sorting purely by
  // import time buried whatever you actually use behind the newest download.
  summaries.sort((a, b) =>
    (b.last_opened_at ?? 0) - (a.last_opened_at ?? 0) || b.stored_at - a.stored_at);
  log.debug(`listCards: done count=${summaries.length} elapsed=${Date.now() - t0}ms`);
  return summaries;
}

export function pushCards(cards: readonly CardSummary[], userId: string | undefined): void {
  send({ type: 'cards_updated', cards }, userId);
}

// Fire-and-forget: chat-open must not block on a storage write, and a lost
// timestamp only costs picker ordering.
let recencyWriteChain: Promise<void> = Promise.resolve();
export async function touchCharacterRecency(
  characterId: string,
  userId: string | undefined,
): Promise<void> {
  if (userId === undefined) return;
  // Serialised, otherwise two rapid chat switches read the same map and the
  // second write drops the first character's timestamp.
  recencyWriteChain = recencyWriteChain.then(async () => {
    try {
      const cur = await readCharacterRecency(userStorage(), userId);
      if (cur.seen[characterId] !== undefined
        && Date.now() - cur.seen[characterId]! < 60_000) return;
      await writeCharacterRecency(userStorage(), userId, touchRecency(cur, characterId, Date.now()));
    } catch (err) {
      log.debug(`touchCharacterRecency: ${errMsg(err)}`);
    }
  });
  return recencyWriteChain;
}
