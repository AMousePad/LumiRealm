import { userIdAls } from '../interpreter/runtime/als.js';

type EventHandler = (raw: unknown, userId: string | undefined, frontendSessionId?: string) => Promise<void>;

// Runs each handler body under the firing user's frame, so attribution survives
// awaits. System events without a user run unwrapped.
export function makeUserScoped(onUser: (userId: string) => void): (handler: EventHandler) => EventHandler {
  return (handler) => (raw, userId, frontendSessionId) =>
    userId
      ? userIdAls.run(userId, () => {
          onUser(userId);
          return handler(raw, userId, frontendSessionId);
        })
      : handler(raw, userId, frontendSessionId);
}

interface LifecycleEventPayload {
  readonly chatId?: string;
  readonly chat?: { readonly id?: string; readonly character_id?: string };
  readonly characterId?: string;
  readonly character_id?: string;
}

export function extractIds(payload: unknown): {
  chatId: string | null;
  characterId: string | null;
} {
  const p = payload as LifecycleEventPayload;
  const chatId = p.chatId ?? p.chat?.id ?? null;
  const characterId = p.characterId ?? p.character_id ?? p.chat?.character_id ?? null;
  return { chatId, characterId };
}

export function dumpPayload(raw: unknown): string {
  try { return JSON.stringify(raw).slice(0, 400); } catch { return '<unstringifiable>'; }
}
