import type { LlmMessageDTO } from 'lumiverse-spindle-types';
import { isFromEnd, type RisuChatRange } from '../core/preset/risup-translator.js';
import type { LumirealmPresetMetadata } from '../core/preset/owned-metadata.js';
import { readLorePlace, readRequestParts, type LorePlace, type PromptRole } from '../core/preset/request-markers.js';
import { removeThoughts } from '../core/preset/thoughts.js';

type HistoryMessage = LlmMessageDTO & {
  __isHistoryPrefix?: boolean;
  __isHistoryItem?: boolean;
  __opaqueMacroOutput?: boolean;
  __historyNameAdded?: boolean;
  __isHistoryGreeting?: boolean;
  __sourceMessageId?: string;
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

const inHistory = (m: HistoryMessage, owned: boolean): boolean =>
  m.__isChatHistory === true || (owned && (m.__isHistoryPrefix === true || m.__isHistoryItem === true));

function mapText(message: HistoryMessage, map: (text: string) => string): HistoryMessage {
  if (typeof message.content === 'string') {
    const content = map(message.content);
    return content === message.content ? message : { ...message, content };
  }
  let changed = false;
  const content = message.content.map(part => {
    if (part.type !== 'text') return part;
    const text = map(part.text);
    if (text === part.text) return part;
    changed = true;
    return { ...part, text };
  });
  return changed ? { ...message, content } : message;
}

const cleanTurnText = (text: string): string => removeThoughts(text.replace(/\{\{(?:inlay|inlayed|inlayeddata)::.+?\}\}/g, ''), true)
  .replace(/\{\{asset_?prompt::.+?\}\}/gsi, '');

const isBlank = (message: HistoryMessage): boolean => typeof message.content === 'string' && !message.content.trim();

// sendChat cleans each turn after the prompt regex ran, drops the turns this leaves empty, and only then places
// depth lore. Without a prompt template it takes the newest turn out first, so lore never lands behind that turn.
function rebuildHistory(messages: readonly HistoryMessage[], splitsLastTurn: boolean): HistoryMessage[] {
  const total = messages.filter(m => inHistory(m, true)).length;
  const before: HistoryMessage[] = [];
  const after: HistoryMessage[] = [];
  const inside: { readonly message: HistoryMessage; readonly following: number }[] = [];
  const history: HistoryMessage[] = [];
  const lore: { readonly message: HistoryMessage; readonly place: LorePlace }[] = [];
  let following = total;
  for (const original of messages) {
    if (!inHistory(original, true)) {
      if (following === total) before.push(original);
      else if (following === 0) after.push(original);
      else inside.push({ message: original, following });
      continue;
    }
    following--;
    const found = original.__isHistoryItem && original.__opaqueMacroOutput && typeof original.content === 'string' ? readLorePlace(original.content) : undefined;
    if (found) lore.push({ message: { ...original, content: found.content }, place: found.place });
    else history.push(original.__isChatHistory && !original.__isHistoryGreeting ? mapText(original, cleanTurnText) : original);
  }
  const last = splitsLastTurn ? history.splice(-1) : [];
  const kept = history.filter(message => !message.__isChatHistory || !isBlank(message));
  for (const { message, place } of lore.sort((a, b) => a.place.order - b.place.order)) {
    kept.splice(place.fromEnd ? kept.length - place.depth : place.depth, 0, message);
  }
  kept.push(...last);
  // Blocks between two chat items keep their distance from the newest turn.
  const length = kept.length;
  for (const { message, following: distance } of inside.reverse()) kept.splice(Math.max(0, length - distance), 0, message);
  return [...before, ...kept, ...after];
}

// sendChat trims after pushPrompts, so spaces beside an internal message boundary survive.
function trimOwnedText(message: HistoryMessage): HistoryMessage {
  return message.__opaqueMacroOutput || inHistory(message, true) ? mapText(message, text => text.trim()) : message;
}

interface Slice { readonly start: number; readonly end: number; readonly systemize: boolean }
interface Entry { readonly message: HistoryMessage; readonly slice?: Slice }

export function applyRisuChatRanges(messages: LlmMessageDTO[], presetMetadata: unknown): LlmMessageDTO[] {
  const metadata = presetMetadata as LumirealmPresetMetadata | null | undefined;
  const owned = metadata?.mode === 'owned-verbatim';
  const systemize = owned && metadata.promptSettings?.sendChatAsSystem === true && !metadata.legacyPrompts;
  const groupSystems = owned && metadata.promptSettings?.squashSystemMessages !== false;
  if (!owned && metadata?.chatRanges === undefined) return messages;
  const ranges: readonly RisuChatRange[] = metadata?.chatRanges === undefined ? [{ start: null, end: 0 }] : metadata.chatRanges;
  if (!Array.isArray(ranges) || !ranges.every(range => isChatRange(range, owned))) {
    throw new TypeError(`Invalid LumiRealm preset chatRanges: ${JSON.stringify(ranges)}`);
  }
  const rows: readonly HistoryMessage[] = owned ? rebuildHistory(messages, metadata.legacyPrompts !== undefined) : messages;
  const partsOf = new Map(owned ? rows.flatMap(message => {
    const parts = message.__opaqueMacroOutput && !inHistory(message, true) && typeof message.content === 'string'
      ? readRequestParts(message.content, message.role as PromptRole) : undefined;
    return parts ? [[message, parts] as const] : [];
  }) : []);
  const tags = [...partsOf.values()].flat();
  // Synthetic lore and the prefix participate in sendChat slices without a source turn ID.
  const history = rows.filter(message => inHistory(message, owned));
  const total = history.length;
  const slices: readonly Slice[] = tags.some(part => part.kind === 'whole') ? [{ start: 0, end: total, systemize }]
    : ranges.map(({ start, end, chatAsOriginalOnSystem }) => ({
      start: start === null ? 0 : Math.max(0, start < 0 ? total + start : start),
      end: Math.max(0, end > 0 ? end : total + end),
      systemize: systemize && !chatAsOriginalOnSystem,
    }));
  const separate = tags.some(part => part.kind === 'slice');
  const entries: Entry[] = [];
  const depthPrompts: { readonly content: string; readonly depth: number }[] = [];
  let index = -1;
  for (const message of rows) {
    if (inHistory(message, owned)) {
      index++;
      const slice = (separate ? slices.slice(0, 1) : slices).find(range => index >= range.start && index < range.end);
      if (slice) entries.push({ message, slice });
      continue;
    }
    const parts = partsOf.get(message);
    if (!parts) entries.push({ message });
    for (const part of parts ?? []) {
      if (part.kind === 'text') entries.push({ message: { ...message, role: part.role, content: part.content } });
      else if (part.kind === 'depth') depthPrompts.push(part);
      else if (part.kind === 'slice') {
        const slice = slices[part.index];
        // The host matches a source ID to one message, so a turn that is sent again goes without it.
        if (slice) for (const turn of history.slice(slice.start, slice.end)) {
          const { __sourceMessageId, ...copy } = turn;
          entries.push({ message: entries.some(entry => entry.message === turn) ? copy : turn, slice });
        }
      }
    }
  }
  const systemized = slices.some(slice => slice.systemize);
  // Plain persisted turns can retain their history identity without an opaque output tag.
  const tagged = systemized && rows.some(m => m.__opaqueMacroOutput);
  const canGroup = (m: HistoryMessage) => m.__opaqueMacroOutput || (systemized && (!tagged || inHistory(m, owned)));
  const result: HistoryMessage[] = [];
  let previousHasMemo = false;
  for (const { message: original, slice } of entries) {
    const message = slice?.systemize ? systemizeChat(original) : original;
    // An empty depth entry still has a slice index and systemizeChat can give it a speaker prefix.
    if (owned && slice && isBlank(message)) continue;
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
  if (!owned) return result;
  const out = result.map(trimOwnedText);
  for (const { content, depth } of depthPrompts) out.splice(out.length - depth, 0, { role: 'system', content });
  return out;
}

const ESCAPED = ['{', '}', '(', ')', '&lt;', '&gt;', ':', ';'];

// The parser returns private-use stand-ins for escaped syntax, which Risu turns back right before it sends the request.
export function unescapeRequest(messages: LlmMessageDTO[]): LlmMessageDTO[] {
  return messages.map(message => mapText(message, text => text.replace(/[\uE9B8-\uE9BF]/g, c => ESCAPED[c.charCodeAt(0) - 0xE9B8]!)));
}
