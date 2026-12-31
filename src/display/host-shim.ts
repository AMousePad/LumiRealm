import type { SpindleDisplayContext } from 'lumiverse-spindle-types';
import type { HostMessage } from '../interpreter/host.js';
import type { TriggerRuntimePreloaded } from '../interpreter/runtime/types.js';
import type { LorebookCache } from '../interpreter/runtime/lorebook.js';
import { getDisplaySnapshot, type DisplaySnapshot } from './snapshot.js';


function leadingGreetingOffset(snap: DisplaySnapshot): 0 | 1 {
  return snap.messagesHost.length > 0 && snap.messagesHost[0]!.role !== 'user'
    ? 1
    : 0;
}

/**
 * Risu indexes the full chat history without the greeting. Lumiverse's
 * messageIndex is relative to the currently loaded page, so display code must
 * resolve against the full snapshot and the message's depth instead.
 */
export function resolveRisuDisplayMessageIndex(
  snap: DisplaySnapshot,
  context: SpindleDisplayContext,
): number {
  if (context.messageId) {
    const hostIndex = snap.messagesHost.findIndex(
      (message) => message.id === context.messageId,
    );
    if (hostIndex >= 0) {
      return Math.max(-1, hostIndex - leadingGreetingOffset(snap));
    }
  }

  if (
    Number.isInteger(context.depth)
    && context.depth >= 0
  ) {
    return Math.max(-1, snap.chat.messages.length - 1 - context.depth);
  }

  return Math.max(-1, snap.chat.messages.length - 1);
}

export function resolveHostDisplayMessageIndex(
  snap: DisplaySnapshot,
  context: SpindleDisplayContext,
): number {
  if (context.messageId) {
    const hostIndex = snap.messagesHost.findIndex(
      (message) => message.id === context.messageId,
    );
    if (hostIndex >= 0) return hostIndex;
  }

  const index = resolveRisuDisplayMessageIndex(snap, context)
    + leadingGreetingOffset(snap);
  return index >= 0 && index < snap.messagesHost.length ? index : -1;
}

/**
 * Risu renders against its live in-memory chat object. The host can render an
 * edited or streaming message before the next backend snapshot arrives, so
 * make the current bubble authoritative for its exact getFullChat() row.
 */
export function withCurrentDisplayMessage(
  snap: DisplaySnapshot,
  context: SpindleDisplayContext,
  content: string,
): DisplaySnapshot {
  const idIndex = context.messageId
    ? snap.messagesHost.findIndex((message) => message.id === context.messageId)
    : -1;
  const contextIndex = context.messageIndex;
  const canAppend =
    idIndex < 0
    && !!context.messageId
    && context.depth === 0
    && (
      contextIndex === undefined
      || (
        Number.isInteger(contextIndex)
        && contextIndex >= 0
        && contextIndex <= snap.messagesHost.length
      )
    );
  const index = idIndex >= 0
    ? idIndex
    : (canAppend
      ? snap.messagesHost.length
      : -1);
  if (index < 0 || index > snap.messagesHost.length) return snap;

  const messagesHost = [...snap.messagesHost];
  const current = messagesHost[index];
  const next: HostMessage = {
    ...current,
    id: context.messageId ?? current?.id ?? '',
    role: context.role ?? current?.role ?? (context.isUser ? 'user' : 'assistant'),
    content,
    ...(current?.luaData && current.content !== content ? { luaData: null } : {}),
  };
  if (
    current?.id === next.id &&
    current.role === next.role &&
    current.content === next.content
  ) return snap;

  if (current) messagesHost[index] = next;
  else messagesHost.push(next);
  return { ...snap, messagesHost };
}

export function buildPreloaded(snap: DisplaySnapshot): TriggerRuntimePreloaded {
  const current = () => {
    const value = getDisplaySnapshot(snap.chatId);
    return value?.characterId === snap.characterId ? value : snap;
  };
  const varsCache: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(snap.vars.local)) varsCache['$' + k] = v;
  const lorebook: LorebookCache = {
    entries: [...snap.lorebookHost],
    primaryBookId: (snap.lorebookHost[0]?.worldBookId as string | undefined) ?? null,
  };
  return {
    varsCache,
    globalVars: { ...snap.vars.global },
    scriptstateDefaults: snap.scriptstateDefaults,
    messagesRaw: snap.messagesHost,
    lorebook,
    luaState: {
      get character() { const value = current(); return { id: value.characterId, ...value.character, name: value.charName }; },
      get persona() { const value = current(); return { id: '', name: value.userName, description: value.personaText, imageId: value.personaImageId }; },
      get authorsNote() { return current().chatAuthorsNote?.content ?? ''; },
      get selectedGreetingIndex() { return current().character.selectedAlternateGreetingIndex; },
    },
  };
}

export type DisplayVarWriteback = (vars: Record<string, string | null>) => void;
