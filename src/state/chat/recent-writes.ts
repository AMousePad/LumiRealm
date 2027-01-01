// A content hash, because the host keeps spindle_metadata on the row and a marker would also match later user
// edits.

import { makeSafeLogger } from '../../log/safe-log.js';

const log = makeSafeLogger('recent-writes');

const TTL_MS = 60_000;
const MAX_ENTRIES = 100;
const RAPID_CONSUME_MS = 100;

interface RecentWrite {
  readonly content: string;
  readonly ts: number;
}

const cache = new Map<string, RecentWrite>();

function key(chatId: string, msgId: string): string {
  return `${chatId}::${msgId}`;
}

export function rememberOurWrite(chatId: string, msgId: string, content: string): void {
  const now = Date.now();
  if (cache.size >= MAX_ENTRIES) {
    for (const [k, v] of cache) {
      if (now - v.ts > TTL_MS) cache.delete(k);
    }
    if (cache.size >= MAX_ENTRIES) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of cache) {
        if (v.ts < oldestTs) { oldestTs = v.ts; oldestKey = k; }
      }
      if (oldestKey) cache.delete(oldestKey);
    }
  }
  cache.set(key(chatId, msgId), { content, ts: now });
}

export function consumeIfOurWrite(chatId: string, msgId: string, content: string): boolean {
  const k = key(chatId, msgId);
  const entry = cache.get(k);
  if (!entry) return false;
  const elapsed = Date.now() - entry.ts;
  if (elapsed > TTL_MS) {
    cache.delete(k);
    return false;
  }
  if (entry.content !== content) return false;
  cache.delete(k);
  if (elapsed >= RAPID_CONSUME_MS) {
    log.info(
      `consumeIfOurWrite: late match chat=${chatId} msg=${msgId} elapsed=${elapsed}ms content_len=${content.length} ` +
        `— normal echoes are <${RAPID_CONSUME_MS}ms; if user reports a "my edit reverted" symptom soon after, suspect false-positive`,
    );
  }
  return true;
}

export function resetRecentWrites(): void {
  cache.clear();
}

export function recentWritesSize(): number {
  return cache.size;
}

export const RECENT_WRITES_TTL_MS = TTL_MS;
export const RECENT_WRITES_MAX = MAX_ENTRIES;
