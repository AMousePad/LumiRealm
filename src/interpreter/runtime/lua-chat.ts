import { makeSafeLogger } from '../../log/safe-log.js';
import { toStr } from '../../util/coerce.js';
import { lumiRoleToRisu, risuRoleToLumi } from '../../util/role-coerce.js';
import type { HostApi, HostMessage } from '../host.js';
import {
  encodeFullChatParts,
  longestIncreasingPositions,
  luaMessageData,
  luaMessageEdit,
  luaMessageFields,
  luaMessageRow,
} from '../lua-message-data.js';
import { recoverFailedChatCut, retainedChatMessages } from './chat.js';
import type { TriggerRuntimeOpts } from './types.js';

const _logSetChat     = makeSafeLogger('runtime.setChat');
const _logSetFullChat = makeSafeLogger('runtime.setFullChat');
const _logAddChat     = makeSafeLogger('runtime.addChat');

export interface LuaChatDeps {
  readonly api: HostApi;
  /** Greeting-excluded messages, mutated in place like Risu's `chat.message`. */
  readonly messages: HostMessage[];
  readonly shared: TriggerRuntimeOpts['luaChat'];
  readonly chatId: string | undefined;
  readonly rememberOurWrite: TriggerRuntimeOpts['rememberOurWrite'];
  readonly onMessageRead: (() => void) | undefined;
}

export interface LuaChat {
  /** Waits for queued row writes and throws the failures they recorded. */
  readonly drain: () => Promise<void>;
  readonly globals: Record<string, unknown>;
}

export function createLuaChat(deps: LuaChatDeps): LuaChat {
  const { api, messages, shared, chatId, rememberOurWrite } = deps;

  // Lumi stores chat messages as individual rows, while Risu mutates one
  // in-memory array and commits its final state. Serialize every row mutation
  // and track IDs assigned to new rows so later edits/deletes cannot race them.
  const pendingSendIds = new WeakMap<HostMessage, Promise<string>>();
  let chatMutationTail: Promise<void> = Promise.resolve();
  let cutChatFailure: { cause: unknown; previous: HostMessage[] } | undefined;
  let chatMutationFailures: unknown[] = [];

  function enqueueChatMutation(label: string, operation: () => Promise<void>): Promise<void> {
    const next = shared?.enqueue ? shared.enqueue(operation) : chatMutationTail.then(operation);
    chatMutationTail = next.catch((err) => {
      _logSetFullChat.warn(
        `${label} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      // Frontend state records its own write failures and raises them from its flush.
      if (!shared?.enqueue) chatMutationFailures.push(err);
    });
    return chatMutationTail;
  }

  async function drainChatMutations(): Promise<void> {
    await chatMutationTail;
    const failures = chatMutationFailures;
    chatMutationFailures = [];
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Lua chat writes failed');
    if (cutChatFailure) {
      const { cause, previous } = cutChatFailure;
      cutChatFailure = undefined;
      await recoverFailedChatCut(api, messages, previous, cause);
    }
  }

  function trackPendingSend(entry: HostMessage, completion: Promise<void>): void {
    pendingSendIds.set(entry, completion.then(() => entry.id));
  }

  function inheritPendingSend(previous: HostMessage, next: HostMessage): void {
    const pendingId = pendingSendIds.get(previous);
    if (!pendingId) return;
    pendingSendIds.set(next, pendingId);
    void pendingId.then((id) => {
      if (id) (next as { id: string }).id = id;
    });
  }

  async function resolveHostMessageId(entry: HostMessage): Promise<string> {
    return pendingSendIds.get(entry) ?? entry.id;
  }

  async function persistChatSend(entry: HostMessage, before?: HostMessage): Promise<void> {
    const beforeId = before ? await resolveHostMessageId(before) : undefined;
    const result = await (shared?.persistence ?? api.chat).sendMessage(entry.content, { role: entry.role, createdAt: entry.createdAt ?? 0,
      ...(entry.luaData ? { luaData: entry.luaData } : {}),
      ...(beforeId ? { beforeId } : {}), ...(shared?.enqueue ? { messageId: entry.id } : {}) });
    const id = result && typeof result.id === 'string' ? result.id : '';
    if (id) (entry as { id: string }).id = id;
  }

  async function persistChatDelete(entry: HostMessage): Promise<void> {
    const id = await resolveHostMessageId(entry);
    if (id) await (shared?.persistence ?? api.chat).deleteMessage(id);
  }

  async function persistChatEdit(previous: HostMessage, next: HostMessage): Promise<void> {
    const id = await resolveHostMessageId(previous);
    if (!id) return;
    if (rememberOurWrite && chatId) {
      try { rememberOurWrite(chatId, id, next.content); } catch { /* */ }
    }
    const edit = luaMessageEdit(previous, next);
    if (edit) await (shared?.persistence ?? api.chat).editMessage(id, edit.content, edit.options);
  }

  function reconcileFullChat(value: unknown): void {
    const parsed = JSON.parse(value as string);

    const previous = [...messages];
    const desired: Pick<HostMessage, 'role' | 'content' | 'luaData'>[] = parsed.map((raw: { role?: unknown; data?: unknown }) => ({
      role: risuRoleToLumi(toStr(raw.role)),
      ...luaMessageFields(raw.data ?? ''),
    }));
    const indexById = new Map<unknown, number>();
    previous.forEach((message, index) => { if (message.id) indexById.set(message.id, index); });
    const matches: (number | undefined)[] = parsed.map(({ chatId }: { chatId?: unknown }) => {
      const index = indexById.get(chatId);
      indexById.delete(chatId);
      return index;
    });
    // The host cannot reorder rows, so a matched row that moved is deleted and sent again.
    const inPlace = longestIncreasingPositions(matches);
    const claimed = new Set(matches);
    const edits: Array<{ previous: HostMessage; next: HostMessage }> = [];
    const deletes: HostMessage[] = [];
    const next: HostMessage[] = [];
    const added = new Set<HostMessage>();

    function keep(oldEntry: HostMessage, wanted: typeof desired[number], createdAt: number | undefined): void {
      if (luaMessageData(oldEntry) === luaMessageData(wanted) && oldEntry.role === wanted.role && (oldEntry.createdAt ?? 0) === (createdAt ?? 0)) {
        next.push(oldEntry);
        return;
      }
      const replacement: HostMessage = { ...oldEntry, ...wanted, ...(createdAt !== undefined ? { createdAt } : {}) };
      inheritPendingSend(oldEntry, replacement);
      edits.push({ previous: oldEntry, next: replacement });
      next.push(replacement);
    }
    function add(wanted: typeof desired[number], createdAt?: number): void {
      const entry: HostMessage = { id: '', ...wanted, ...(createdAt !== undefined ? { createdAt } : {}) };
      added.add(entry);
      next.push(entry);
    }

    let desiredStart = 0, previousStart = 0;
    for (const position of [...inPlace, desired.length]) {
      const previousEnd = position < desired.length ? matches[position]! : previous.length;
      // Rows without a known chatId reuse the host rows at their place until the roles diverge.
      const unclaimed = previous.slice(previousStart, previousEnd).filter((_, offset) => !claimed.has(previousStart + offset));
      let reused = 0, reusing = true;
      for (let i = desiredStart; i < position; i++) {
        const match = matches[i];
        if (match !== undefined) { add(desired[i]!, previous[match]!.createdAt); continue; }
        const candidate = unclaimed[reused];
        reusing &&= candidate?.role === desired[i]!.role;
        if (reusing) { keep(candidate!, desired[i]!, 0); reused++; } else add(desired[i]!);
      }
      deletes.push(...unclaimed.slice(reused));
      if (position === desired.length) break;
      keep(previous[previousEnd]!, desired[position]!, previous[previousEnd]!.createdAt);
      desiredStart = position + 1;
      previousStart = previousEnd + 1;
    }
    const kept = new Set(inPlace);
    matches.forEach((match, i) => { if (match !== undefined && !kept.has(i)) deletes.push(previous[match]!); });
    const sends: { entry: HostMessage; before: HostMessage | undefined }[] = [];
    for (let i = next.length - 1, before: HostMessage | undefined; i >= 0; i--) {
      if (added.has(next[i]!)) sends.unshift({ entry: next[i]!, before });
      else before = next[i];
    }
    messages.splice(0, messages.length, ...next);

    if (edits.length > 0 || deletes.length > 0 || sends.length > 0) {
      const completion = enqueueChatMutation('setFullChat', async () => {
        for (const edit of edits) await persistChatEdit(edit.previous, edit.next);
        for (const entry of deletes) await persistChatDelete(entry);
        for (const { entry, before } of sends) await persistChatSend(entry, before);
      });
      for (const { entry } of sends) trackPendingSend(entry, completion);
    }
    _logSetFullChat.info(
      `reconciled old=${previous.length} new=${next.length} edits=${edits.length} ` +
        `deletes=${deletes.length} sends=${sends.length} chatId=${chatId ?? '<none>'}`,
    );
  }

  function readMessages(): HostMessage[] { deps.onMessageRead?.(); return messages; }

  return {
    drain: drainChatMutations,
    globals: {
      getChatMain: (_id: unknown, index: unknown) => {
        const m = readMessages().at(Number(index));
        // Risu chat.message[i].role is 'user' | 'char' (scriptings.ts:154-165,182).
        // Cards branch on `msg.role == "char"`; surface Lumi roles in Risu shape.
        return JSON.stringify(m ? luaMessageRow(m) : null);
      },
      setChat: (_id: unknown, index: unknown, value: unknown) => {
        const n = Math.trunc(Number(index)) || 0;
        const real = n >= 0 ? n : messages.length + n;
        if (!messages[real]) {
          // Risu silently no-ops on out-of-range; log for diagnosis (off-by-one callers).
          _logSetChat.warn(
            `out-of-range index=${index} ` +
              `(real=${real}, messages.length=${messages.length}): ignored`,
          );
          return;
        }
        // Persist verbatim, Risu parity. Normalizing here stripped card
        // pseudo-markup like <title> and baked the style wrap into storage.
        const fields = luaMessageFields(value ?? '');
        const raw = fields.content;
        const msgId = messages[real]!.id;
        const prevContent = luaMessageData(messages[real]!);

        // No-op write: Lua read the message via `getChat(N)`, did some logic
        // that didn't actually mutate the body, then wrote the same string
        // back. Cards do this routinely as part of "set var X then nudge"
        // patterns (a settings-toggle trigger flips `ui_sys_stat` and
        // re-writes the same already-resolved greeting, expecting the next
        // render to re-evaluate `{{getvar::ui_sys_stat}}` in the
        // display-regex panel rule).
        //
        // Skip when the value is identical to what's already stored. Lua's
        // intent ("nudge a re-render") is satisfied by the
        // `notifyStateChanged` calls earlier in the same trigger body
        // (reloadDisplay / v2UpdateGUI). The chat row stays unchanged.
        if ((value ?? '') === prevContent) {
          _logSetChat.info(
            `index=${index} (real=${real}) msgId=${msgId} len=${raw.length} ` +
              `chatId=${chatId ?? '<none>'} no-op (raw === prev) — ` +
              `skipped editMessage`,
          );
          return;
        }

        const oldEntry = messages[real]!;
        const newEntry = { ...oldEntry, ...fields };
        messages[real] = newEntry;

        _logSetChat.info(
          `index=${index} (real=${real}) msgId=${msgId} ` +
            `len=${raw.length} chatId=${chatId ?? '<none>'}`,
        );

        // Editing an addChat'd message before its sendMessage resolved: id is
        // still ''. Carry the pending mapping to the replacement object (so a
        // later removeChat can still delete the row) and apply the edit once
        // the real id lands instead of dropping it on editMessage('').
        inheritPendingSend(oldEntry, newEntry);
        enqueueChatMutation('setChat', () => persistChatEdit(oldEntry, newEntry));
      },
      setChatRole: (_id: unknown, index: unknown, value: unknown) => {
        const rawIndex = Math.trunc(Number(index)) || 0;
        const n = rawIndex < 0 ? messages.length + Math.trunc(rawIndex) : Math.trunc(rawIndex);
        if (!messages[n]) return;
        const previous = messages[n]!;
        const role = value === 'user' ? 'user' : 'assistant';
        if (previous.role === role) return;
        const next = { ...previous, role };
        messages[n] = next;
        inheritPendingSend(previous, next);
        enqueueChatMutation('setChatRole', () => persistChatEdit(previous, next));
      },
      cutChat: (_id: unknown, start: unknown, end: unknown) => {
        const previous = [...messages];
        const kept = retainedChatMessages(previous, start, end);
        const keep = new Set(kept);
        const removed = messages.filter(message => !keep.has(message)).reverse();
        messages.splice(0, messages.length, ...kept);
        enqueueChatMutation('cutChat', async () => {
          if (cutChatFailure) {
            cutChatFailure.previous.push(...removed);
            return;
          }
          try {
            for (const message of removed) {
              const id = await resolveHostMessageId(message);
              if (!id) throw new Error('Cut message has no persisted ID');
              await api.chat.deleteMessage(id);
            }
          } catch (cause) { cutChatFailure = { cause, previous }; }
        });
      },
      removeChat: (_id: unknown, index: unknown) => {
        const [m] = messages.splice(Number(index), 1);
        if (m) enqueueChatMutation('removeChat', () => persistChatDelete(m));
      },
      addChat: (_id: unknown, role: unknown, value: unknown) => {
        const fields = luaMessageFields(value ?? '');
        const raw = fields.content;
        const lumiRole = risuRoleToLumi(toStr(role));
        const entry: HostMessage = { id: '', role: lumiRole, ...fields };
        messages.push(entry);
        _logAddChat.info(
          `role=${toStr(role)} len=${raw.length} chatId=${chatId ?? '<none>'}`,
        );
        trackPendingSend(
          entry,
          enqueueChatMutation('addChat', () => persistChatSend(entry)),
        );
      },
      insertChat: (_id: unknown, index: unknown, role: unknown, value: unknown) => {
        const n = Math.trunc(Number(index)) || 0;
        const at = n < 0 ? Math.max(0, messages.length + n) : Math.min(n, messages.length);
        const before = messages[at];
        const entry: HostMessage = { id: '', role: role === 'user' ? 'user' : 'assistant', ...luaMessageFields(value ?? ''), createdAt: 0 };
        messages.splice(at, 0, entry);
        trackPendingSend(entry, enqueueChatMutation('insertChat', () => persistChatSend(entry, before)));
      },
      getChatData: (_id: unknown, index: number) => { const message = readMessages().at(index); return message ? luaMessageData(message) ?? '' : ''; },
      getChatRole: (_id: unknown, index: number) => { const message = readMessages().at(index); return message ? lumiRoleToRisu(message.role) : ''; },
      getRecentChatsMain: (_id: unknown, count: number) => JSON.stringify(readMessages().slice(Math.max(0, messages.length - Math.max(0, Math.floor(count || 0)))).map(luaMessageRow)),
      getChatLength: (_id: unknown) => readMessages().length,
      getFullChatMain: (_id: unknown) => JSON.stringify(readMessages().map(luaMessageRow)),
      getFullChatPartsMain: (_id: unknown) => encodeFullChatParts(readMessages().map(luaMessageRow)),
      setFullChatMain: (_id: unknown, value: unknown) => { reconcileFullChat(value); },
    },
  };
}
