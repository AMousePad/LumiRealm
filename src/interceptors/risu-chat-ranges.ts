import type { LlmMessageDTO } from 'lumiverse-spindle-types';
import { isFromEnd, type RisuChatRange } from '../core/preset/risup-translator.js';

const isChatRange = (range: unknown, owned: boolean): range is RisuChatRange => {
  const { start, end } = (range ?? {}) as Partial<RisuChatRange>;
  if (owned) return (start === null || Number.isSafeInteger(start)) && Number.isSafeInteger(end);
  return (start === null || isFromEnd(start)) && (end === 0 || isFromEnd(end));
};

// Keeps the chat-history turns inside any chat slice of the imported Risu preset, indexing the history
// the way Risu's sendChat 'chat' case indexes its chat list. Hosts without preset metadata send undefined.
export function applyRisuChatRanges(messages: LlmMessageDTO[], presetMetadata: unknown): LlmMessageDTO[] {
  const metadata = presetMetadata as { chatRanges?: unknown; mode?: string } | null | undefined;
  const ranges = metadata?.chatRanges;
  if (ranges === undefined) return messages;
  if (!Array.isArray(ranges) || !ranges.every(range => isChatRange(range, metadata?.mode === 'owned-verbatim'))) {
    throw new TypeError(`Invalid LumiRealm preset chatRanges: ${JSON.stringify(ranges)}`);
  }
  // The prefix participates in sendChat slices without a source turn ID.
  const inHistory = (message: LlmMessageDTO & { __isHistoryPrefix?: boolean }) =>
    message.__isChatHistory || (metadata?.mode === 'owned-verbatim' && message.__isHistoryPrefix === true);
  const total = messages.filter(inHistory).length;
  const slices = (ranges as RisuChatRange[]).map(({ start, end }) => ({
    start: start === null ? 0 : start < 0 ? total + start : start,
    end: end > 0 ? end : total + end,
  }));
  let index = -1;
  return messages.filter((message) => {
    if (!inHistory(message)) return true;
    index++;
    return slices.some(range => index >= range.start && index < range.end);
  });
}
