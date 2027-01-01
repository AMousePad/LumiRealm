declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

const AUTHORS_NOTE_CACHE_TTL_MS = 2000;
const notesByChat = new Map<string, { at: number; value: string }>();

export function invalidateAuthorsNoteCache(chatId?: string): void {
  if (chatId === undefined) notesByChat.clear();
  else notesByChat.delete(chatId);
}

export async function readChatAuthorsNote(chatId: string, userId: string): Promise<string> {
  const hit = notesByChat.get(chatId);
  if (hit && Date.now() - hit.at < AUTHORS_NOTE_CACHE_TTL_MS) return hit.value;
  const chat = (await spindle.chats.get(chatId, userId || undefined)) as {
    metadata?: Record<string, unknown>;
  } | null;
  const note = chat?.metadata?.['authors_note'];
  const raw = note && typeof note === 'object' ? (note as { content?: unknown }).content : '';
  const value = typeof raw === 'string' ? raw : '';
  notesByChat.set(chatId, { at: Date.now(), value });
  return value;
}
