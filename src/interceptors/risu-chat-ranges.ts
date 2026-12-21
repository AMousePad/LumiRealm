import type { LlmMessageDTO } from 'lumiverse-spindle-types';
import { isFromEnd, type RisuChatRange } from '../core/preset/risup-translator.js';
import type { LumirealmPresetMetadata } from '../core/preset/owned-metadata.js';

type HistoryMessage = LlmMessageDTO & {
  __isHistoryPrefix?: boolean;
  __isHistoryItem?: boolean;
  __isWorldInfoEntry?: boolean;
  __opaqueMacroOutput?: boolean;
  __historyNameAdded?: boolean;
  attr?: string[];
  memo?: string;
};

const isChatRange = (range: unknown, owned: boolean): range is RisuChatRange => {
  const { start, end, chatAsOriginalOnSystem } = (range ?? {}) as Partial<RisuChatRange>;
  if (owned) return (start === null || Number.isSafeInteger(start)) && Number.isSafeInteger(end)
    && (chatAsOriginalOnSystem === undefined || typeof chatAsOriginalOnSystem === 'boolean');
  return (start === null || isFromEnd(start)) && (end === 0 || isFromEnd(end));
};

// Risu's systemizeChat removes speaker metadata once it has moved the name into the text.
function systemizeChat(message: HistoryMessage): HistoryMessage {
  if (message.role !== 'user' && message.role !== 'assistant') return message;
  const { name, memo, reasoning_content, thinking_blocks, reasoning_details, thought_signature, partial, ...rest } = message;
  const prefix = name?.startsWith('example_') ? name + ': ' : (message.__historyNameAdded || message.attr?.includes('nameAdded')) ? '' : message.role + ': ';
  let content = rest.content;
  if (typeof content === 'string') content = prefix + content;
  else if (prefix) {
    const [first, ...parts] = content;
    content = first?.type === 'text' ? [{ ...first, text: prefix + first.text }, ...parts] : [{ type: 'text', text: prefix }, ...content];
  }
  return { ...rest, role: 'system', content };
}

// sendChat trims after pushPrompts, so spaces beside an internal message boundary survive.
function trimOwnedText(message: HistoryMessage): HistoryMessage {
  if (!message.__opaqueMacroOutput || typeof message.content !== 'string') return message;
  const content = message.content.trim();
  return content === message.content ? message : { ...message, content };
}

export function applyRisuChatRanges(messages: LlmMessageDTO[], presetMetadata: unknown): LlmMessageDTO[] {
  const metadata = presetMetadata as LumirealmPresetMetadata | null | undefined;
  const owned = metadata?.mode === 'owned-verbatim';
  const systemize = owned && metadata.promptSettings?.sendChatAsSystem === true && !metadata.legacyPrompts;
  const groupSystems = owned && metadata.promptSettings?.squashSystemMessages !== false;
  const isDepth = (m: HistoryMessage) => m.__isHistoryItem && m.__isWorldInfoEntry && m.__opaqueMacroOutput;
  if (!owned && metadata?.chatRanges === undefined) return messages;
  const ranges: readonly RisuChatRange[] = metadata?.chatRanges === undefined ? [{ start: null, end: 0 }] : metadata.chatRanges;
  if (!Array.isArray(ranges) || !ranges.every(range => isChatRange(range, owned))) {
    throw new TypeError(`Invalid LumiRealm preset chatRanges: ${JSON.stringify(ranges)}`);
  }
  // Synthetic lore and the prefix participate in sendChat slices without a source turn ID.
  const inHistory = (message: HistoryMessage) => message.__isChatHistory || (owned && (message.__isHistoryPrefix === true || message.__isHistoryItem === true));
  const total = messages.filter(inHistory).length;
  const slices = ranges.map(({ start, end, chatAsOriginalOnSystem }) => ({
    start: start === null ? 0 : start < 0 ? total + start : start,
    end: end > 0 ? end : total + end,
    systemize: systemize && !chatAsOriginalOnSystem,
  }));
  const systemized = slices.some(slice => slice.systemize);
  // Plain persisted turns can retain their history identity without an opaque output tag.
  const tagged = systemized && messages.some((m: HistoryMessage) => m.__opaqueMacroOutput);
  const canGroup = (m: HistoryMessage) => m.__opaqueMacroOutput || (systemized && (!tagged || inHistory(m)));
  const result: HistoryMessage[] = [];
  let index = -1;
  let previousHasMemo = false;
  for (const original of messages) {
    let message: HistoryMessage = original;
    if (inHistory(message)) {
      index++;
      const slice = slices.find(range => index >= range.start && index < range.end);
      if (!slice) continue;
      if (slice.systemize) message = systemizeChat(message);
      // An empty depth entry still has a slice index and systemizeChat can give it a speaker prefix.
      if (owned && isDepth(message) && typeof message.content === 'string' && !message.content.trim()) continue;
    }
    const last = result.at(-1);
    // pushPrompts retains the memo on NewChat and turns already sent as system.
    const hasMemo = message.__isHistoryPrefix === true || (original.role === 'system' && original.__isChatHistory === true);
    // Anchors and depth entries can become adjacent only after placement and slicing.
    if (groupSystems && message.role === 'system' && last?.role === 'system' && canGroup(last) && canGroup(message)
        && !hasMemo && !previousHasMemo
        && last.name === message.name && last.memo === message.memo && typeof last.content === 'string' && typeof message.content === 'string') {
      result[result.length - 1] = { ...last, content: last.content + '\n\n' + message.content };
    } else result.push(message);
    previousHasMemo = hasMemo;
  }
  return owned ? result.map(trimOwnedText) : result;
}
