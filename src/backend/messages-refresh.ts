declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import { setCachedMessages } from '../interpreter/messages-cache.js';
import { errMsg } from '../util/coerce.js';
import { hostMessageTime } from '../interpreter/message-time.js';
import { log } from './log.js';

// Strip msgs[0] when it's the greeting (non-user) so cached array sits in
// Risu frame, currentMessageIndex (also Risu-frame) indexes correctly.
const messagesCacheInflight = new Map<string, Promise<void>>();
export async function refreshMessagesCache(chatId: string, _userId: string | undefined): Promise<void> {
  if (!chatId) return;
  const existing = messagesCacheInflight.get(chatId);
  if (existing) return existing;
  const task = (async () => {
    try {
      const raw = (await spindle.chat.getMessages(chatId)) as unknown as readonly Record<string, unknown>[];
      const arr = Array.isArray(raw) ? raw : [];
      const sliced = arr.length > 0 && arr[0] && arr[0].role !== 'user' ? arr.slice(1) : arr;
      const msgs = sliced.map((m) => {
        const role = m.role === 'user' ? ('user' as const) : ('assistant' as const);
        const content = typeof m.content === 'string' ? m.content : '';
        return { role, content, createdAt: hostMessageTime(m) };
      });
      setCachedMessages(chatId, msgs);
    } catch (err) {
      log.warn(`refreshMessagesCache: chat=${chatId} failed: ${errMsg(err)}`);
    } finally {
      messagesCacheInflight.delete(chatId);
    }
  })();
  messagesCacheInflight.set(chatId, task);
  return task;
}
