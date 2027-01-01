// Risu parity: triggers.ts, scripts.ts, parser.svelte.ts, scriptings.ts.

import {
  type HostApi,
  type DispatchData,
  type ScriptNS,
  type TriggerRuntimeOpts,
  type HostMessage,
  RisuCompatUnsupportedError,
} from './host.js';
import { sha256Hex } from '../util/sha256.js';
import { buildRisuChatView } from './risu-chat-view.js';
import { makeVarsApi, createTriggerLocalState } from './runtime/vars.js';
import { createLuaTemplateParser, createTriggerTemplateParser } from './runtime/template.js';
import { prepareLuaHostState, type LuaHostState } from './runtime/lua-state.js';
import { LuaCallbackError, type ExecuteOpts } from './lua-engine.js';
import { currentUserId } from './runtime/als.js';
import { hasTriggerTemplate } from '../core/triggers/templates.js';
import { advanceTriggerControl, type TriggerControlState } from '../core/triggers/control-flow.js';
import type { TriggerEffect } from '../core/schemas/triggerscript.js';
import { runCollectionEffect } from './runtime/arrays-dicts.js';
import { makeChatApi, retainedChatMessages, recoverFailedChatCut } from './runtime/chat.js';
import { makeCharacterNoteApi } from './runtime/character-note.js';
import {
  makeLorebookApi,
  sortLorebookEntriesBySourceOrder,
  withModuleLorebooks,
  type LorebookCache,
} from './runtime/lorebook.js';
import { makeDisplayStateApi } from './runtime/display-state.js';
import { makeLuaRequest } from './runtime/request.js';
import { isNaiCharacterList, naiCharacterRequest, orientResolution } from './runtime/nai-characters.js';
import { runLLM as _runLLM, parseLuaPromptArg, axLLMMode, AX_LLM_MODES } from './runtime/llm.js';
import {
  extractRegex,
  runRegexEffect,
  random,
  setCharAt,
  splitString,
} from './runtime/strings-regex.js';
import { toStr } from '../util/coerce.js';
import { encodeFullChatParts, longestIncreasingPositions, luaMessageData, luaMessageEdit, luaMessageFields, luaMessageRow } from '../util/lua-message-data.js';
import { makeSafeLogger } from '../util/safe-log.js';
import { samplersToWire } from '../util/samplers-wire.js';
import { risuRoleToLumi, lumiRoleToRisu } from '../util/role-coerce.js';

const _logStateChanged    = makeSafeLogger('runtime.stateChanged');
const _logMake            = makeSafeLogger('runtime.makeRisuTriggerRuntime');
const _logTriggercode     = makeSafeLogger('runtime.triggercode');
const _logRunLua          = makeSafeLogger('runtime.runLua');
const _logAlert           = makeSafeLogger('runtime.showAlert');
const _logSetChat         = makeSafeLogger('runtime.setChat');
const _logSetFullChat     = makeSafeLogger('runtime.setFullChat');
const _logAddChat         = makeSafeLogger('runtime.addChat');
const _logLLMMain         = makeSafeLogger('runtime.LLMMain');
const _logAxLLMMain       = makeSafeLogger('runtime.axLLMMain');
const _logFlush           = makeSafeLogger('runtime.flush');
const _logLuaPrint        = makeSafeLogger('runtime.lua');
const _logImageGen        = makeSafeLogger('runtime.imageGen');

type WasmoonExec = (
  code: string,
  globals: Record<string, unknown>,
  opts: ExecuteOpts & { wasmoonKey: string },
) => Promise<unknown>;
let _wasmoonExec: WasmoonExec | null = null;
export function setWasmoonExecutor(fn: WasmoonExec | null): void { _wasmoonExec = fn; }

// Compiled triggers' rtOpts are JSON-frozen, so non-serialisable fields
// (Function, Set) ride the side-channel. Safe: dispatch is serial,
// workers are single-user-scoped.
import {
  type DispatchContext,
  type AuxDebugCaptureEvent,
  getDispatchContext,
} from './runtime/dispatch-context.js';
export {
  getDispatchContext,
  withDispatchContext,
} from './runtime/dispatch-context.js';
export type { AuxDebugCaptureEvent } from './runtime/dispatch-context.js';

import { loadGlobalVars, loadVars, saveVars } from './runtime/chat-state.js';
import { adoptInvocation, cloneInvocation, commitInvocation, initializeInvocation, invocationHostApi, type TriggerInvocationState } from './runtime/invocation.js';

export { compareValues } from './runtime/compare.js';
export { applyMatchTemplate } from './runtime/match-template.js';
import { calculate } from './runtime/calc.js';
import { compareValues, compareTriggerCondition } from './runtime/compare.js';
import { unsupported } from './runtime/unsupported.js';
import { LOCAL_LORE_KEY, readLocalLore, upsertLocalLore, createLocalLoreFrame, publishLocalLoreFrame, upsertFrameLocalLore } from './runtime/local-lore.js';


export type RisuBinding =
  | 'input'
  | 'request'
  | 'output'
  | 'display'
  | 'start'
  | 'manual';

export interface RisuTriggerRuntime {
  readonly displayMode: boolean;
  readonly lowLevelAccess: boolean;
  readonly characterId: string | null;
  stopSending: boolean;
  sendAIprompt: boolean;
  // resolution
  prepareTemplates(): Promise<void>;
  resolve(value: unknown, kind: 'var' | 'value' | 'regex' | string): string;
  setVar(name: string, value: unknown): void;
  setResult(name: string, value: unknown): void;
  getVar(name: string): string;
  declareLocalVar(name: string, value: unknown, indent: number): void;
  setvarV1(name: string, op: string, rawValue: unknown): void;
  setvarV2(name: string, op: string, value: unknown): void;
  compare(a: unknown, b: unknown, op: string): boolean;
  checkConditions(conditions: readonly unknown[]): boolean;
  advanceControl(effects: readonly TriggerEffect[], index: number, state: TriggerControlState): Promise<number | undefined>;
  // control flow
  loopTick(): number;
  sleep(ms: number): Promise<void>;
  // chat / messaging
  impersonate(role: 'user' | 'char' | string, value: unknown): Promise<void>;
  systemPrompt(location: 'start' | 'historyend' | 'promptend' | string, value: unknown): Promise<void>;
  command(value: unknown): Promise<never>;
  cutChat(start: unknown, end: unknown, defaultInvalidEnd?: boolean): Promise<void>;
  modifyChat(index: unknown, value: unknown): Promise<void>;
  updateGUI(): Promise<void>;
  updateChatAt(i: unknown): Promise<void>;
  tokenize(value: unknown): never;
  quickSearchChat(value: unknown, condition: string, depth: unknown): boolean;
  getLastMessage(): string;
  getMessageAtIndex(i: unknown): string;
  getMessageCount(): number;
  getLastUserMessage(): string;
  getLastCharMessage(): string;
  getFirstMessage(): string;
  // alert / llm / recursion
  showAlert(type: unknown, value: unknown, inputVar: string | null): Promise<void>;
  alertInput(display: unknown): Promise<string>;
  alertSelect(display: unknown, options: unknown): Promise<string>;
  runLLM(value: unknown, model: string, streaming?: boolean): Promise<string>;
  checkSimilarity(value: unknown, source: unknown): Promise<never>;
  runImgGen(value: unknown, neg: unknown): Promise<never>;
  runTrigger(name: unknown): Promise<void>;
  runCode(code: unknown): Promise<void>;
  runLua(code: unknown, luaOpts?: Record<string, unknown>): Promise<unknown>;
  // string / regex / random
  extractRegex(value: unknown, regex: unknown, flags: unknown, result: unknown, v1?: boolean): string;
  regexEffect(effect: TriggerEffect): void;
  random(min: unknown, max: unknown): number;
  setCharAt(source: unknown, index: unknown, value: unknown): string;
  splitString(source: unknown, delimiter: unknown, kind?: string): readonly string[];
  calculate(expression: unknown, expressionType: string, outputVar: string): void;
  collectionEffect(effect: TriggerEffect): void;
  // character / persona / note
  getCharacterDesc(): Promise<string>;
  setCharacterDesc(value: unknown): Promise<void>;
  getPersonaDesc(): Promise<string>;
  setPersonaDesc(value: unknown): Promise<void>;
  getReplaceGlobalNote(): Promise<string>;
  setReplaceGlobalNote(value: unknown): Promise<void>;
  getAuthorNote(): Promise<string>;
  setAuthorNote(value: unknown): Promise<void>;
  // lorebook
  modifyLorebook(target: unknown, value: unknown): Promise<void>;
  getLorebookByKey(target: unknown): string;
  getLorebookCount(): number;
  getLorebookEntry(index: unknown): string;
  setLorebookActivation(index: unknown, value: boolean): Promise<void>;
  getLorebookIndexViaName(name: unknown): number;
  getAllLorebooks(): string[];
  getLorebookByName(name: unknown): number[];
  getLorebookByIndex(index: unknown): string;
  createLorebook(name: unknown, key: unknown, content: unknown, order: unknown): Promise<void>;
  modifyLorebookByIndex(index: unknown, name: unknown, key: unknown, content: unknown, order: unknown): Promise<void>;
  deleteLorebookByIndex(index: unknown): Promise<void>;
  setLorebookAlwaysActive(index: unknown, value: boolean): Promise<void>;
  // display / request
  getDisplayState(): string;
  setDisplayState(v: unknown): void;
  getRequestState(i: unknown): string;
  setRequestState(i: unknown, v: unknown): void;
  getRequestStateRole(i: unknown): string;
  setRequestStateRole(i: unknown, v: unknown): void;
  getRequestStateLength(): number;
  getRequestStateMessages(): readonly {
    readonly role: string;
    readonly content: string;
  }[];
  // lifecycle
  // Resolves true when a dirty var write was persisted (Risu varChanged analog).
  flush(): Promise<boolean>;
  warnDroppedTriggerCode(label?: string): void;
}


export async function makeRisuTriggerRuntime(
  api: HostApi,
  data: DispatchData,
  scriptNs: ScriptNS,
  opts: TriggerRuntimeOpts = {},
): Promise<RisuTriggerRuntime> {
  const invocation: TriggerInvocationState = opts.invocationState ?? { stopSending: false };
  const displayMode = !!opts.displayMode;
  const lowLevelAccess = !!opts.lowLevelAccess;
  const characterId = opts.characterId || null;

  // Side-channel wins for `binding` so the dispatcher can run a start-declared
  // Lua trigger on output mode (Risu type-bypass; see DispatchContext.binding).
  const dispatchCtx: DispatchContext = getDispatchContext() ?? {};
  const binding = toStr(dispatchCtx.binding ?? opts.binding ?? '');
  const portalChatId: string | undefined = opts.chatId ?? dispatchCtx.chatId;
  const rememberOurWrite: ((chatId: string, msgId: string, content: string) => void) | undefined =
    opts.rememberOurWrite ?? dispatchCtx.rememberOurWrite;
  const stateChanged: ((source?: string, index?: unknown) => void) | undefined =
    opts.stateChanged ?? dispatchCtx.stateChanged;
  const auxConnectionId: string | null =
    (opts.auxConnectionId ?? dispatchCtx.auxConnectionId ?? null);
  const auxModelOverride: string | null =
    (opts.auxModelOverride ?? dispatchCtx.auxModelOverride ?? null);
  const auxSamplers = opts.auxSamplers ?? dispatchCtx.auxSamplers ?? null;
  // Submodel falls back to aux config when unset (single-connection users keep prior behaviour).
  const submodelConnectionId: string | null =
    (opts.submodelConnectionId ?? dispatchCtx.submodelConnectionId ?? auxConnectionId);
  const submodelModelOverride: string | null =
    (opts.submodelModelOverride ?? dispatchCtx.submodelModelOverride ?? auxModelOverride);
  const submodelSamplers = opts.submodelSamplers ?? dispatchCtx.submodelSamplers ?? auxSamplers;
  const auxDebugCapture: ((event: AuxDebugCaptureEvent) => void) | undefined =
    opts.auxDebugCapture ?? dispatchCtx.auxDebugCapture;
  const imageConnectionId: string | null =
    (opts.imageConnectionId ?? dispatchCtx.imageConnectionId ?? null);
  const imageModelOverride: string | null =
    (opts.imageModelOverride ?? dispatchCtx.imageModelOverride ?? null);
  const naiSettings = opts.naiSettings ?? dispatchCtx.naiSettings ?? null;
  const auxParamsWire = samplersToWire(auxSamplers);
  const submodelParamsWire = samplersToWire(submodelSamplers);
  const auxPrefillCompat: boolean =
    Boolean(opts.auxPrefillCompat ?? dispatchCtx.auxPrefillCompat ?? false);
  const submodelPrefillCompat: boolean =
    Boolean(opts.submodelPrefillCompat ?? dispatchCtx.submodelPrefillCompat ?? auxPrefillCompat);
  function notifyStateChanged(source: string, index?: unknown): void {
    if (!stateChanged) {
      _logStateChanged.info(`source=${source} → <no-callback> (no-op)`);
      return;
    }
    _logStateChanged.info(`source=${source} → calling backend`);
    try { stateChanged(source, index); }
    catch (err) {
      _logStateChanged.warn(`callback threw: ${(err as Error).message}`);
    }
  }
  {
    const bindingSrc = dispatchCtx.binding !== undefined
      ? 'side-channel'
      : (opts.binding !== undefined ? 'opts' : '<none>');
    _logMake.info(
      `chatId=${portalChatId ?? '<none>'} ` +
        `rememberOurWrite=${rememberOurWrite ? 'wired' : '<none>'} ` +
        `stateChanged=${stateChanged ? 'wired' : '<none>'} ` +
        `auxConn=${auxConnectionId ?? '<default>'} auxModel=${auxModelOverride ?? '<connection>'} ` +
        `auxParams=${auxParamsWire ? Object.keys(auxParamsWire).join(',') : '<preset>'} ` +
        `submodelConn=${submodelConnectionId ?? '<inherit-aux>'} ` +
        `submodelModel=${submodelModelOverride ?? '<connection>'} ` +
        `submodelParams=${submodelParamsWire ? Object.keys(submodelParamsWire).join(',') : '<preset>'} ` +
        `binding=${binding}(src=${bindingSrc}) characterId=${characterId ?? '<none>'}`,
    );
  }

  // Per-await timing: every step here is an IPC round-trip in Spindle; the
  // editDisplay listenEdit chain creates a fresh runtime per trigger (16x on
  // a 16-trigger card), so the factory cost dominates the wall-clock budget.
  //
  // PRELOAD FAST-PATH: when caller passes `opts.preloaded`, we skip the
  // matching IPC fetch and reuse the provided snapshot. Used by
  // `runListenEditChain` to share one snapshot across all triggers in the
  // same chain, dropping repeated Spindle worker IPC channel pressure that
  // caused 4.5s stalls per stuck call.
  const preloaded = opts.preloaded;
  const _factoryStart = Date.now();
  const globalVarsPromise = preloaded?.globalVars
    ? Promise.resolve({ ...preloaded.globalVars })
    : loadGlobalVars(api);
  let varsPromise: Promise<Record<string, string | null>>;
  let isInheritedVarsCache = false;
  let _tVars = 0;
  let _varsSrc: 'inherited' | 'preloaded' | 'fetched' = 'fetched';
  const inheritedFrame = invocation.varsCache;
  if (inheritedFrame) {
    varsPromise = Promise.resolve(inheritedFrame);
    isInheritedVarsCache = true;
    _varsSrc = 'inherited';
  } else if (preloaded?.varsCache) {
    // Isolate invocation state from its preload; frontend Lua uses live
    // variable accessors independently of this copy.
    varsPromise = Promise.resolve({ ...preloaded.varsCache });
    _varsSrc = 'preloaded';
  } else {
    const _t0 = Date.now();
    varsPromise = loadVars(api).then(vars => { _tVars = Date.now() - _t0; return vars; });
  }
  const [varsCache, globalVarsCache] = await Promise.all([varsPromise, globalVarsPromise]);
  invocation.varsCache = varsCache;
  let messagesCache: HostMessage[] = [];
  // Risu's `char.firstMessage` (greeting), excluded from messagesCache to
  // match `chat.message[]`. getFirstMessage / getCharacterLastMessage use it.
  let firstMessage: string | undefined;
  let _msgsCount = 0;
  let _msgsSrc: 'preloaded' | 'fetched' = 'fetched';
  const _tMsgsStart = Date.now();
  try {
    if (opts.luaChat && !opts.invocationState) {
      messagesCache = opts.luaChat.messages;
      firstMessage = opts.luaChat.firstMessage;
      _msgsSrc = 'preloaded';
    } else if (invocation.messagesCache) {
      messagesCache = invocation.messagesCache;
      firstMessage = invocation.firstMessage;
      _msgsSrc = 'preloaded';
    } else if (preloaded?.messagesRaw) {
      _msgsSrc = 'preloaded';
      _msgsCount = preloaded.messagesRaw.length;
      const view = buildRisuChatView({ messages: preloaded.messagesRaw.map((m) => ({ ...m })) });
      messagesCache = view.messages;
      firstMessage = view.greeting;
      if (view.adjustments.length > 0) {
        _logMake.info(`chat-view from-len=${_msgsCount} to-len=${messagesCache.length} adjustments=[${view.adjustments.join(', ')}] src=preloaded`);
      }
    } else {
      const msgs = await api.chat.getMessages();
      _msgsCount = msgs.length;
      const view = buildRisuChatView({ messages: msgs.map((m) => ({ ...m })) });
      messagesCache = view.messages;
      firstMessage = view.greeting;
      if (view.adjustments.length > 0) {
        _logMake.info(`chat-view from-len=${msgs.length} to-len=${messagesCache.length} adjustments=[${view.adjustments.join(', ')}]`);
      }
    }
  } catch { messagesCache = []; }
  invocation.messagesCache = messagesCache;
  if (firstMessage !== undefined) invocation.firstMessage = firstMessage;
  initializeInvocation(invocation, api, (id, content) => {
    if (opts.invocationState && rememberOurWrite && portalChatId) {
      try { rememberOurWrite(portalChatId, id, content); } catch { /* */ }
    }
  });
  api = opts.invocationState ? invocationHostApi(invocation) : invocation.live!.api;
  const _tMsgs = _msgsSrc === 'preloaded' ? 0 : Date.now() - _tMsgsStart;

  const lorebook: LorebookCache = { entries: [], primaryBookId: null };
  let _tCharGet = 0;
  let _tLore = 0;
  let _bookCount = 0;
  let _entryCount = 0;
  let _loreSrc: 'preloaded' | 'fetched' = 'fetched';
  if (preloaded?.lorebook) {
    _loreSrc = 'preloaded';
    // Reuse the entries array by reference , entries are read-only in the
    // listenEdit case (editDisplay can't write lorebook). The primaryBookId
    // carries through for `getLorebookCount`/etc.
    lorebook.entries = preloaded.lorebook.entries;
    lorebook.primaryBookId = preloaded.lorebook.primaryBookId;
    _entryCount = lorebook.entries.length;
    _bookCount = lorebook.primaryBookId ? 1 : 0;
  } else {
    try {
      const cid = characterId || (data && (data as { characterId?: string }).characterId);
      if (cid) {
        const _tCharStart = Date.now();
        const char = await api.characters.get(cid);
        _tCharGet = Date.now() - _tCharStart;
        const bookIds = char && Array.isArray(char.worldBookIds) ? char.worldBookIds : [];
        _bookCount = bookIds.length;
        if (bookIds.length > 0 && api.worldInfo && api.worldInfo.entries) {
          lorebook.primaryBookId = bookIds[0] ?? null;
          const _tLoreStart = Date.now();
          for (const bid of bookIds) {
            try {
              const res = await api.worldInfo.entries.list(bid, { limit: 1000 });
              if (res && Array.isArray(res.data)) {
                _entryCount += res.data.length;
                lorebook.entries.push(...sortLorebookEntriesBySourceOrder(
                  res.data.map((e) => ({ ...e, worldBookId: e.worldBookId || bid })),
                ));
              }
            } catch { /* skip */ }
          }
          _tLore = Date.now() - _tLoreStart;
        }
      }
    } catch { /* world_books permission not granted */ }
  }
  // A preloaded snapshot carries only the character's own books, so listenEdit
  // chains pass their module lore rows through opts. The fetched path can also
  // read them from the dispatch context.
  const rawExtra = preloaded?.lorebook
    ? opts.moduleLorebooks ?? []
    : opts.moduleLorebooks ?? dispatchCtx.moduleLorebooks ?? [];
  const extraLorebooks = Array.isArray(rawExtra)
    ? rawExtra
    : (rawExtra && typeof rawExtra === 'object')
    ? Object.values(rawExtra as unknown as Record<string, unknown>).flat()
    : [];
  lorebook.entries = withModuleLorebooks(lorebook.entries, extraLorebooks);

  const _factoryTotal = Date.now() - _factoryStart;
  // Always emit so we capture per-trigger factory cost in editDisplay chains.
  // The chain creates a fresh runtime per trigger; with 16 triggers and an
  // IPC cost per await, even "fast" individual factories add up to seconds.
  // src= field tells you which preload path actually fired (preloaded vs.
  // fetched vs. inherited from a parent runTrigger).
  _logMake.info(
    `factory.timing total=${_factoryTotal}ms vars=${_tVars}ms (src=${_varsSrc}) ` +
      `msgs=${_tMsgs}ms (n=${_msgsCount} src=${_msgsSrc}) chars.get=${_tCharGet}ms ` +
      `lore=${_tLore}ms (books=${_bookCount} entries=${_entryCount} src=${_loreSrc}) ` +
      `inherited=${isInheritedVarsCache} chatId=${portalChatId ?? '<none>'} ` +
      `binding=${binding} characterId=${characterId ?? '<none>'}`,
  );

  // Lumi stores chat messages as individual rows, while Risu mutates one
  // in-memory array and commits its final state. Serialize every row mutation
  // and track IDs assigned to new rows so later edits/deletes cannot race them.
  const pendingSendIds = new WeakMap<HostMessage, Promise<string>>();
  let chatMutationTail: Promise<void> = Promise.resolve();
  let cutChatFailure: { cause: unknown; previous: HostMessage[] } | undefined;
  let chatMutationFailures: unknown[] = [];

  function enqueueChatMutation(label: string, operation: () => Promise<void>): Promise<void> {
    const next = opts.luaChat?.enqueue ? opts.luaChat.enqueue(operation) : chatMutationTail.then(operation);
    chatMutationTail = next.catch((err) => {
      _logSetFullChat.warn(
        `${label} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      // Frontend state records its own write failures and raises them from its flush.
      if (!opts.luaChat?.enqueue) chatMutationFailures.push(err);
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
      await recoverFailedChatCut(api, messagesCache, previous, cause);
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
    const result = await (opts.luaChat?.persistence ?? api.chat).sendMessage(entry.content, { role: entry.role, createdAt: entry.createdAt ?? 0,
      ...(entry.luaData ? { luaData: entry.luaData } : {}),
      ...(beforeId ? { beforeId } : {}), ...(opts.luaChat?.enqueue ? { messageId: entry.id } : {}) });
    const id = result && typeof result.id === 'string' ? result.id : '';
    if (id) (entry as { id: string }).id = id;
  }

  async function persistChatDelete(entry: HostMessage): Promise<void> {
    const id = await resolveHostMessageId(entry);
    if (id) await (opts.luaChat?.persistence ?? api.chat).deleteMessage(id);
  }

  async function persistChatEdit(previous: HostMessage, next: HostMessage): Promise<void> {
    const id = await resolveHostMessageId(previous);
    if (!id) return;
    if (rememberOurWrite && portalChatId) {
      try { rememberOurWrite(portalChatId, id, next.content); } catch { /* */ }
    }
    const edit = luaMessageEdit(previous, next);
    if (edit) await (opts.luaChat?.persistence ?? api.chat).editMessage(id, edit.content, edit.options);
  }

  function reconcileFullChat(value: unknown): void {
    const parsed = JSON.parse(value as string);

    const previous = [...messagesCache];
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
    messagesCache.splice(0, messagesCache.length, ...next);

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
        `deletes=${deletes.length} sends=${sends.length} chatId=${portalChatId ?? '<none>'}`,
    );
  }

  // `dirty` boxed so flush() observes setVar writes across the closure boundary.
  const dirty = invocation.live!.dirty;
  const localState = opts.localState ?? createTriggerLocalState();
  const tempVars = displayMode ? {} : undefined;
  const onVarRead = opts.onVarRead;
  let parseTemplate: ((text: string) => string) | undefined;
  async function prepareTemplates(): Promise<void> {
    if (parseTemplate) return;
    const prepare = opts.templateContext ?? dispatchCtx.templateContext;
    if (!prepare) return;
    parseTemplate = createTriggerTemplateParser(await prepare(), (scope, name) => {
      if (scope === 'global') {
        onVarRead?.(name, 'global');
        return globalVarsCache[name] ?? 'null';
      }
      return _vars.getStoredVar(name);
    });
  }
  const _vars = makeVarsApi({
    varsCache,
    ...localState,
    dirty,
    storedVars: () => invocation.live!.varsCache,
    onStoredWrite: () => { invocation.live!.varsCache = varsCache; },
    characterId,
    parseTemplate: text => {
      if (!hasTriggerTemplate(text)) return text;
      if (!parseTemplate) throw new RisuCompatUnsupportedError('trigger templates', 'no evaluation context was prepared');
      return parseTemplate(text);
    },
    ...(onVarRead ? { onVarRead: (n: string) => onVarRead(n, 'chat') } : {}),
    ...(preloaded?.scriptstateDefaults !== undefined
      ? { scriptstateDefaults: preloaded.scriptstateDefaults }
      : {}),
    ...(tempVars !== undefined ? { tempVars } : {}),
  });
  const { getVar, setVar, resolve, declareLocalVar, setvarV1, setvarV2 } = _vars;

  let sendAIprompt = false;
  const loopCounter: { value: number } = { value: 0 };
  const additionalSysPrompt = invocation.live!.additionalSysPrompt;

  const _chat = makeChatApi(api, { messagesCache, loopCounter, additionalSysPrompt, firstMessage, deferSystemPrompt: Boolean(opts.invocationState) }, notifyStateChanged);
  const {
    getMessageCount, getLastMessage, getMessageAtIndex,
    getLastUserMessage, getLastCharMessage, getFirstMessage,
    impersonate, systemPrompt, command, cutChat: cutChatMessages, modifyChat,
    updateGUI, updateChatAt, tokenize, quickSearchChat,
  } = _chat;

  async function cutChat(start: unknown, end: unknown, defaultInvalidEnd = false): Promise<void> {
    await drainChatMutations();
    await cutChatMessages(start, end, defaultInvalidEnd);
  }

  function compare(a: unknown, b: unknown, op: string): boolean {
    return compareValues(a, b, op);
  }

  function checkConditions(conditions: readonly unknown[]): boolean {
    if (!Array.isArray(conditions)) return true;
    for (const c of conditions) {
      if (!c || typeof c !== 'object') continue;
      const co = c as Record<string, unknown>;
      const type = co['type'];
      let pass = true;
      if (type === 'var' || type === 'value' || type === 'chatindex') {
        const source = type === 'chatindex' ? String(getMessageCount())
          : type === 'value' ? toStr(co['var']) : getVar(toStr(co['var']));
        const target = resolve(co['value'], 'value');
        pass = compareTriggerCondition(resolve(source, 'value'), target, toStr(co['operator']));
      } else if (type === 'exists') {
        const needle = resolve(resolve(co['value'], 'value'), 'value');
        const joined = messagesCache.slice(-Number(co['depth'])).map(m => m.content).join(' ');
        if (co['type2'] === 'loose') pass = joined.toLowerCase().includes(needle.toLowerCase());
        else if (co['type2'] === 'strict') pass = joined.split(' ').includes(needle);
        else if (co['type2'] === 'regex') pass = new RegExp(needle).test(joined);
      }
      if (!pass) return false;
    }
    return true;
  }

  async function showAlert(type: unknown, value: unknown, inputVar: string | null): Promise<void> {
    const v = toStr(value);
    switch (type) {
      case 'normal':
      case 'error':
        if (!api.ui?.alert) return unsupported('showAlert', 'requires api.ui.alert');
        // Risu runTrigger continues while the notice is open.
        void api.ui.alert(v, type === 'error' ? 'error' : 'info')
          .catch(error => _logAlert.error(`Alert failed: ${String(error)}`));
        break;
      case 'input':
        setVar(inputVar ?? '', await alertInput(v));
        break;
      case 'select':
        setVar(inputVar ?? '', await alertSelect(undefined, v.split('§')));
        break;
    }
  }

  async function alertInput(display: unknown): Promise<string> {
    if (!api.ui?.prompt) return unsupported('alertInput', 'requires api.ui.prompt');
    return toStr(await api.ui.prompt(toStr(display), '') ?? '');
  }

  async function alertSelect(display: unknown, options: unknown): Promise<string> {
    if (api.ui && typeof api.ui.pick === 'function') {
      const opts = Array.isArray(options) ? options.map(toStr) : [];
      // Risu alertSelect and AlertComp serialize labels through this delimiter.
      const message = display === undefined ? opts.join('||') : `__DISPLAY__${toStr(display)}||${opts.join('||')}`;
      const hasDisplay = message.startsWith('__DISPLAY__');
      const parts = (hasDisplay ? message.substring(11) : message).split('||');
      const title = hasDisplay ? parts.shift()! : '';
      const r = await api.ui.pick(title, parts);
      return r ?? '';
    }
    return unsupported('alertSelect', 'requires api.ui.pick');
  }

  async function runLLM(value: unknown, model: string, _streaming?: boolean): Promise<string> {
    return _runLLM(
      api,
      {
        submodelConnectionId,
        submodelModelOverride,
        submodelParamsWire,
        submodelPrefillCompat,
        auxPrefillCompat,
        ...(auxDebugCapture ? { auxDebugCapture } : {}),
      },
      value,
      model,
      _streaming,
    );
  }

  async function checkSimilarity(value: unknown, source: unknown): Promise<never> {
    void value; void source;
    return unsupported('checkSimilarity', 'requires HypaProcessor / vector-store equivalent; corpus usage = 0 effects');
  }

  async function runImgGen(value: unknown, neg: unknown): Promise<never> {
    void value; void neg;
    return unsupported('runImgGen', 'requires Lumiverse-side image-gen pipeline; corpus usage = 0 effects');
  }

  async function runTrigger(name: unknown): Promise<void> {
    await drainChatMutations();
    const mod = await scriptNs.require('risu-manual-' + toStr(name)) as { run?: (ctx: unknown) => Promise<{ aborted?: boolean } | 'abort' | void> } | null;
    if (!mod || typeof mod.run !== 'function') return;
    const child = cloneInvocation(invocation);
    const result = await mod.run({ api, data, script: scriptNs, invocationState: child });
    if (result === 'abort' || result?.aborted) return;
    adoptInvocation(invocation, child);
    if (!opts.invocationState) await commitInvocation(invocation, portalChatId);
  }

  // Risu dropped triggercode; runCode is a no-op for parity.
  async function runCode(code: unknown): Promise<void> {
    warnDroppedTriggerCode(toStr(code).slice(0, 60));
  }

  // Per-label dedup so each distinct triggercode body warns once per dispatch.
  const triggerCodeWarned = new Set<string>();
  function warnDroppedTriggerCode(label?: string): void {
    const key = label && label.length > 0 ? label : '<unspecified>';
    if (triggerCodeWarned.has(key)) return;
    triggerCodeWarned.add(key);
    _logTriggercode.warn(
      `dropped (Risu parity: triggercode no longer dispatched). ` +
      `characterId=${characterId ?? '<none>'} binding=${binding ?? '<none>'} ` +
      `body[0..60]=${JSON.stringify(key)}`,
    );
  }

  let luaState: LuaHostState | undefined = preloaded?.luaState;
  let parseLuaTemplate = opts.luaTemplate;
  let selectedGreetingIndex = -1;
  const identityWrites: Promise<void>[] = [];
  let localLore = opts.localLore ?? invocation.localLoreAccess;
  async function prepareLocalLore(): Promise<void> {
    if (!localLore) {
      let entries = readLocalLore({ [LOCAL_LORE_KEY]: await api.chat.getMetadata(LOCAL_LORE_KEY) });
      let tail = Promise.resolve();
      localLore = {
        get: () => entries,
        upsert: entry => {
          entries = upsertLocalLore(entries, entry);
          const write = tail.then(() => api.chat.upsertLocalLore?.(entry) ?? unsupported('upsertLocalLoreBook', 'requires chat-local lore persistence'));
          tail = write.catch(() => {});
          return write;
        },
        replace: value => {
          entries = value;
          const write = tail.then(() => api.chat.replaceLocalLore?.(value) ?? unsupported('localLore', 'requires copied chat adoption'));
          tail = write.catch(() => {});
          return write;
        },
      };
    }
    invocation.localLoreAccess = localLore;
    if (opts.copyCharacter) invocation.localLore ??= createLocalLoreFrame(localLore);
  }
  if (opts.copyCharacter) await prepareLocalLore();
  async function adoptCharacterLocalLore(): Promise<void> {
    if (invocation.localLore) await publishLocalLoreFrame(invocation.localLore, 'character');
  }
  async function prepareLua(): Promise<void> {
    luaState ??= await prepareLuaHostState(api, characterId ?? data.characterId);
    await prepareLocalLore();
    if (parseLuaTemplate) return;
    const prepare = opts.templateContext ?? dispatchCtx.templateContext;
    if (!prepare) return;
    const input = await prepare();
    selectedGreetingIndex = input.character?.selectedAlternateGreetingIndex ?? -1;
    parseLuaTemplate = createLuaTemplateParser(() => ({
      ...input,
      charName: luaState!.character?.name ?? input.charName,
      userName: luaState!.persona?.name ?? input.userName,
      personaText: luaState!.persona?.description ?? input.personaText ?? '',
      character: { ...input.character, ...luaState!.character },
      chat: { ...input.chat, messages: messagesCache.map(m => ({ ...m, createdAt: m.createdAt ?? 0, role: risuRoleToLumi(lumiRoleToRisu(m.role)) as 'user' | 'assistant' | 'system' })), messageCount: messagesCache.length,
        lastMessage: messagesCache.at(-1)?.content ?? '', lastUserMessage: getLastUserMessage(''),
        lastCharMessage: getLastCharMessage(selectedGreetingText()) },
    }), (scope, name) => {
      onVarRead?.(name, scope === 'global' ? 'global' : 'chat');
      return opts.luaVariables ? opts.luaVariables.get(name, scope === 'global' ? 'global' : 'chat')
        : scope === 'global' ? globalVarsCache[name] ?? 'null' : _vars.getStoredVar(name);
    });
  }
  function characterGreeting(index: unknown): string | undefined {
    const character = luaState!.character;
    return index === -1 ? character?.firstMessage : character?.alternateGreetings?.[index as number] ?? '';
  }
  function selectedGreetingText(): string {
    return characterGreeting(luaState!.selectedGreetingIndex ?? selectedGreetingIndex) ?? '';
  }
  function luaCbs(value: unknown): string {
    if (!parseLuaTemplate) return unsupported('lua.cbs', 'no synchronous evaluation context was prepared');
    return parseLuaTemplate(value as string);
  }
  function updateLuaCharacter(patch: Partial<import('./host.js').HostCharacter>): void {
    const character = luaState!.character;
    if (!character) return unsupported('lua.character', 'no current character');
    if (!luaState!.updateCharacter) return unsupported('lua.character', 'character state is read-only');
    const pending = luaState!.updateCharacter(patch);
    pending.catch(() => undefined);
    identityWrites.push(pending);
  }

  async function runLua(code: unknown, luaOpts?: Record<string, unknown>): Promise<unknown> {
    // RISU_COMPAT_VERBOSE=1 enables phase/globals logging.
    let verbose = false;
    try {
      verbose = typeof process !== 'undefined'
        && (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.RISU_COMPAT_VERBOSE === '1';
    } catch { /* */ }
    const rlog = _logRunLua.info;
    const rverbose = (m: string) => { if (verbose) rlog(m); };
    const rerr = _logRunLua.error;
    const codeStr = toStr(code);
    const tStart = Date.now();
    rlog(`START binding=${binding} code_len=${codeStr.length} characterId=${characterId ?? '<none>'} entry=${String(luaOpts?.['entry'] ?? '<default>')}`);
    rverbose(`START ctx varsCache_keys=${Object.keys(varsCache).length} messagesCache_count=${messagesCache.length} lorebook_entries=${lorebook.entries.length}`);
    rverbose(`luaOpts=${JSON.stringify(luaOpts ?? {})}`);
    const lua = await scriptNs.require('risu-compat-lua') as { execute?: (code: string, globals: unknown, opts: unknown) => Promise<unknown> } | null;
    if (!lua || typeof lua.execute !== 'function') {
      rerr(`risu-compat-lua bridge missing/invalid: require returned ${lua === null ? 'null' : typeof lua}`);
      return unsupported('runLua', 'risu-compat-lua bridge failed to load exports.execute');
    }
    const entryMap: Record<string, string> = {
      input: 'onInput', output: 'onOutput', start: 'onStart',
      manual: 'onButtonClick', request: 'onRequest',
    };
    const effective: Record<string, unknown> = { ...(luaOpts || {}) };
    if (!effective['entry']) {
      if (binding === 'manual' && typeof data.manualName === 'string') {
        const mode = data.manualName;
        effective['mode'] ??= mode;
        effective['entry'] = ['input', 'output', 'start'].includes(mode) ? entryMap[mode] : mode;
        if (['editInput', 'editOutput', 'editDisplay', 'editRequest'].includes(mode)) {
          effective['entry'] = 'callListenMain';
          effective['args'] ??= [mode, undefined, mode === 'editDisplay' ? '' : '""', '{}'];
        } else if (mode === 'onButtonClick') effective['args'] ??= [undefined, ''];
      } else effective['entry'] = entryMap[binding] || binding || 'onRun';
    }
    if (!effective['args']) effective['args'] = [];
    effective['data'] ??= (effective['args'] as readonly unknown[])[1] ?? '';
    rverbose(`calling lua.execute entry=${String(effective['entry'])} args=${JSON.stringify(effective['args'])}`);
    await prepareLua();
    effective['mode'] = effective['mode'] ?? (effective['entry'] === 'callListenMain'
      ? (effective['args'] as unknown[])[0]
      : ['input', 'output', 'start'].includes(binding) ? binding : effective['entry']);
    effective['scope'] = currentUserId() ?? '';
    effective['enforceAccess'] = true;
    effective['lowLevelAccess'] = lowLevelAccess;
    effective['synchronizeState'] = luaState?.synchronize;
    effective['signal'] = opts.luaSignal;
    const globals = makeRisuLuaGlobals();
    rverbose(`globals keys=${Object.keys(globals).length}: ${Object.keys(globals).slice(0, 20).join(',')}${Object.keys(globals).length > 20 ? '…' : ''}`);
    const wasmoonKey = typeof effective['wasmoonKey'] === 'string' ? effective['wasmoonKey'] as string : null;
    try {
      let result = (wasmoonKey && _wasmoonExec)
        ? await _wasmoonExec(codeStr, globals, { ...effective as ExecuteOpts, wasmoonKey })
        : await lua.execute(codeStr, globals, effective);
      if (effective['entry'] === 'callListenMain' && effective['mode'] !== 'editDisplay') {
        try { result = JSON.parse(result as string); }
        catch (err) {
          // runScripted retains the raw return when its JSON.parse assignment fails.
          rerr(`Lua edit result is not JSON: ${String(err)}`);
          return result;
        }
      }
      const preview = result === undefined ? 'undefined' : String(JSON.stringify(result) ?? '').slice(0, 200);
      rlog(`DONE elapsed=${Date.now() - tStart}ms result_type=${typeof result} result_preview=${preview}`);
      if (result === false) invocation.stopSending = true;
      return result;
    } catch (err) {
      rerr(`THREW after ${Date.now() - tStart}ms: ${(err as Error).message}`);
      if (!(err instanceof LuaCallbackError)) {
        // Risu keeps writes made before a chunk aborts, even when no callback ran.
        await flush();
        throw err;
      }
      return undefined;
    } finally {
      await opts.luaVariables?.flush();
    }
  }

  function makeRisuLuaGlobals(): Record<string, unknown> {
    function readMessages(): HostMessage[] { opts.onMessageRead?.(); return messagesCache; }
    function luaReject(name: string, reason: string): () => Promise<never> {
      return function () {
        return Promise.reject(new Error('risu-compat: lua.' + name + ' unavailable: ' + reason));
      };
    }
    function writeVariable(key: unknown, value: unknown): true | undefined {
      const name = toStr(key);
      const text = toStr(value);
      if (opts.luaVariables) return opts.luaVariables.set(name, text) === true ? true : undefined;
      if (varsCache['$' + name] === text) return;
      setVar(name, text);
      return true;
    }
    return {
      getChatVar: (_id: unknown, key: unknown) => {
        const k = toStr(key);
        if (!opts.luaVariables) return getVar(k);
        onVarRead?.(k, 'chat');
        return opts.luaVariables.get(k, 'chat');
      },
      setChatVar: (_id: unknown, key: unknown, value: unknown) => { writeVariable(key, value); },
      setChatVarChanged: (_id: unknown, key: unknown, value: unknown) => writeVariable(key, value),
      getGlobalVar: (_id: unknown, key: unknown) => {
        const k = toStr(key);
        onVarRead?.(k, 'global');
        return opts.luaVariables ? opts.luaVariables.get(k, 'global') : globalVarsCache[k] ?? 'null';
      },
      stopChat: (_id: unknown) => { invocation.stopSending = true; },
      // Risu parity: fire-and-forget. Returning the Promise would force Lua to await or leak an unhandledRejection on modal-infra throw.
      alertError: (_id: unknown, value: unknown) => {
        if (api.ui?.alert) {
          api.ui.alert(toStr(value), 'error').catch(() => { /* swallow */ });
          return;
        }
        try { api.ui?.toast?.(toStr(value), 'error'); } catch { /* */ }
      },
      alertNormal: (_id: unknown, value: unknown) => {
        if (api.ui?.alert) {
          api.ui.alert(toStr(value), 'info').catch(() => { /* swallow */ });
          return;
        }
        try { api.ui?.toast?.(toStr(value), 'info'); } catch { /* */ }
      },
      alertInput: (_id: unknown, value: unknown, defaultValue: unknown) => {
        if (!api.ui?.prompt) return Promise.reject(new Error('risu-compat: lua.alertInput requires api.ui.prompt'));
        return api.ui.prompt(toStr(value), toStr(defaultValue ?? '')).then((r) => toStr(r ?? ''));
      },
      alertSelect: (_id: unknown, options: unknown) => {
        return alertSelect(undefined, options);
      },
      alertConfirm: (_id: unknown, value: unknown) => {
        if (!api.ui?.confirm) return Promise.reject(new Error('risu-compat: lua.alertConfirm requires api.ui.confirm'));
        return api.ui.confirm(toStr(value), '');
      },
      getChatMain: (_id: unknown, index: unknown) => {
        const m = readMessages().at(Number(index));
        // Risu chat.message[i].role is 'user' | 'char' (scriptings.ts:154-165,182).
        // Cards branch on `msg.role == "char"`; surface Lumi roles in Risu shape.
        return JSON.stringify(m ? luaMessageRow(m) : null);
      },
      setChat: (_id: unknown, index: unknown, value: unknown) => {
        const n = Math.trunc(Number(index)) || 0;
        const real = n >= 0 ? n : messagesCache.length + n;
        if (!messagesCache[real]) {
          // Risu silently no-ops on out-of-range; log for diagnosis (off-by-one callers).
          _logSetChat.warn(
            `out-of-range index=${index} ` +
              `(real=${real}, messagesCache.length=${messagesCache.length}): ignored`,
          );
          return;
        }
        // Persist verbatim, Risu parity. Normalizing here stripped card
        // pseudo-markup like <title> and baked the style wrap into storage.
        const fields = luaMessageFields(value ?? '');
        const raw = fields.content;
        const msgId = messagesCache[real]!.id;
        const prevContent = luaMessageData(messagesCache[real]!);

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
              `chatId=${portalChatId ?? '<none>'} no-op (raw === prev) — ` +
              `skipped editMessage`,
          );
          return;
        }

        const oldEntry = messagesCache[real]!;
        const newEntry = { ...oldEntry, ...fields };
        messagesCache[real] = newEntry;

        _logSetChat.info(
          `index=${index} (real=${real}) msgId=${msgId} ` +
            `len=${raw.length} chatId=${portalChatId ?? '<none>'}`,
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
        const n = rawIndex < 0 ? messagesCache.length + Math.trunc(rawIndex) : Math.trunc(rawIndex);
        if (!messagesCache[n]) return;
        const previous = messagesCache[n]!;
        const role = value === 'user' ? 'user' : 'assistant';
        if (previous.role === role) return;
        const next = { ...previous, role };
        messagesCache[n] = next;
        inheritPendingSend(previous, next);
        enqueueChatMutation('setChatRole', () => persistChatEdit(previous, next));
      },
      cutChat: (_id: unknown, start: unknown, end: unknown) => {
        const previous = [...messagesCache];
        const kept = retainedChatMessages(previous, start, end);
        const keep = new Set(kept);
        const removed = messagesCache.filter(message => !keep.has(message)).reverse();
        messagesCache.splice(0, messagesCache.length, ...kept);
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
        const [m] = messagesCache.splice(Number(index), 1);
        if (m) enqueueChatMutation('removeChat', () => persistChatDelete(m));
      },
      addChat: (_id: unknown, role: unknown, value: unknown) => {
        const fields = luaMessageFields(value ?? '');
        const raw = fields.content;
        const lumiRole = risuRoleToLumi(toStr(role));
        const entry: HostMessage = { id: '', role: lumiRole, ...fields };
        messagesCache.push(entry);
        _logAddChat.info(
          `role=${toStr(role)} len=${raw.length} chatId=${portalChatId ?? '<none>'}`,
        );
        trackPendingSend(
          entry,
          enqueueChatMutation('addChat', () => persistChatSend(entry)),
        );
      },
      insertChat: (_id: unknown, index: unknown, role: unknown, value: unknown) => {
        const n = Math.trunc(Number(index)) || 0;
        const at = n < 0 ? Math.max(0, messagesCache.length + n) : Math.min(n, messagesCache.length);
        const before = messagesCache[at];
        const entry: HostMessage = { id: '', role: role === 'user' ? 'user' : 'assistant', ...luaMessageFields(value ?? ''), createdAt: 0 };
        messagesCache.splice(at, 0, entry);
        trackPendingSend(entry, enqueueChatMutation('insertChat', () => persistChatSend(entry, before)));
      },
      getChatData: (_id: unknown, index: number) => { const message = readMessages().at(index); return message ? luaMessageData(message) ?? '' : ''; },
      getChatRole: (_id: unknown, index: number) => { const message = readMessages().at(index); return message ? lumiRoleToRisu(message.role) : ''; },
      getRecentChatsMain: (_id: unknown, count: number) => JSON.stringify(readMessages().slice(Math.max(0, messagesCache.length - Math.max(0, Math.floor(count || 0)))).map(luaMessageRow)),
      getChatLength: (_id: unknown) => readMessages().length,
      getFullChatMain: (_id: unknown) => JSON.stringify(readMessages().map(luaMessageRow)),
      getFullChatPartsMain: (_id: unknown) => encodeFullChatParts(readMessages().map(luaMessageRow)),
      setFullChatMain: (_id: unknown, value: unknown) => { reconcileFullChat(value); },
      sleep: (_id: unknown, ms: number) => new Promise<boolean>(resolve => setTimeout(() => resolve(true), ms)),
      cbs: luaCbs,
      logMain: (value: string) => { _logLuaPrint.debug(JSON.parse(value)); },
      // reloadDisplay forces refresh from async/callback paths.
      reloadDisplay: (_id: unknown) => {
        notifyStateChanged('reloadDisplay');
      },
      updateDisplay: (_id: unknown) => {
        notifyStateChanged('updateDisplay');
      },
      reloadChat: (_id: unknown, index: unknown) => {
        notifyStateChanged('reloadChat', index);
      },
      getName: (_id: unknown) => luaState!.character?.name,
      setName: (_id: unknown, name: unknown) => {
        if (typeof name !== 'string') throw new Error('Invalid data type');
        updateLuaCharacter({ name });
      },
      getDescription: (_id: unknown) => luaState!.character?.description,
      setDescription: (_id: unknown, description: string) => { updateLuaCharacter({ description }); },
      // Lua passes -1 or nothing for the first message and counts alternate greetings from 0.
      getCharacterFirstMessage: (_id: unknown, index: unknown) => characterGreeting(index ?? -1),
      setCharacterFirstMessage: (_id: unknown, firstMessage: unknown) => {
        if (typeof firstMessage !== 'string') return false;
        updateLuaCharacter({ firstMessage });
        return true;
      },
      getPersonaName: (_id: unknown) => luaState!.persona?.name ?? data.userName ?? 'user',
      getPersonaDescription: (_id: unknown) => luaCbs(luaState!.persona?.description ?? ''),
      getAuthorsNote: (_id: unknown) => {
        if (luaState!.authorsNote) return luaState!.authorsNote;
        onVarRead?.('__risu_author_note__', 'chat');
        return varsCache['$__risu_author_note__'] ?? '';
      },
      getBackgroundEmbedding: (_id: unknown) => {
        if (!luaState!.character || !('backgroundHTML' in luaState!.character)) return unsupported('lua.getBackgroundEmbedding', 'host character state does not expose background HTML');
        return luaState!.character.backgroundHTML;
      },
      setBackgroundEmbedding: (_id: unknown, backgroundHTML: unknown) => {
        if (typeof backgroundHTML !== 'string') return false;
        if (!luaState!.character || !('backgroundHTML' in luaState!.character)) return unsupported('lua.setBackgroundEmbedding', 'host character state does not expose background HTML');
        updateLuaCharacter({ backgroundHTML });
        return true;
      },
      getCharacterLastMessage: (_id: unknown) => { readMessages(); return getLastCharMessage(selectedGreetingText()); },
      getUserLastMessage: (_id: unknown) => { readMessages(); return getLastUserMessage(''); },
      // Returns {success,result} JSON. Gated on lowLevelAccess.
      LLMMain: async (_id: unknown, promptStr: unknown, _useMulti: unknown, _optionsStr: unknown): Promise<string | undefined> => {
        if (!lowLevelAccess) {
          JSON.parse(promptStr as string);
          return undefined;
        }
        if (!api.llm?.generate) {
          return JSON.stringify({
            success: false,
            result: 'risu-compat: api.llm.generate not available on this host',
          });
        }
        const msgs = parseLuaPromptArg(promptStr);
        const tStart = Date.now();
        try {
          const r = await api.llm.generate({ messages: msgs, ...(auxPrefillCompat ? { prefillCompat: true } : {}) });
          const out = toStr(r && r.content);
          _logLLMMain.info(
            `msgs=${msgs.length} elapsed=${Date.now() - tStart}ms ` +
              `out_len=${out.length} chatId=${portalChatId ?? '<none>'}`,
          );
          return JSON.stringify({ success: true, result: out });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          _logLLMMain.warn(`failed elapsed=${Date.now() - tStart}ms: ${msg}`);
          return JSON.stringify({ success: false, result: 'Error: ' + msg });
        }
      },
      // Same shape as LLMMain. Every mode but submodel uses the aux connection, the only other model setting here.
      axLLMMain: async (_id: unknown, promptStr: unknown, _useMulti: unknown, optionsStr: unknown): Promise<string | undefined> => {
        if (!lowLevelAccess) {
          JSON.parse(promptStr as string);
          return undefined;
        }
        const mode = axLLMMode(optionsStr);
        if (!AX_LLM_MODES.has(mode)) {
          return JSON.stringify({ result: 'Error: Invalid axLLM mode: ' + String(mode), success: false });
        }
        const channel = mode === 'submodel' ? 'submodel' : 'aux';
        const route = mode === 'submodel'
          ? { connectionId: submodelConnectionId, model: submodelModelOverride, params: submodelParamsWire, prefill: submodelPrefillCompat }
          : { connectionId: auxConnectionId, model: auxModelOverride, params: auxParamsWire, prefill: auxPrefillCompat };
        if (!api.llm?.generate) {
          return JSON.stringify({
            success: false,
            result: 'risu-compat: api.llm.generate not available on this host',
          });
        }
        const msgs = parseLuaPromptArg(promptStr);
        const tStart = Date.now();
        const generateReq: {
          messages: { role: string; content: string }[];
          model?: string;
          connectionId?: string;
          parameters?: Record<string, number>;
          prefillCompat?: boolean;
        } = {
          messages: msgs,
          ...(route.connectionId ? { connectionId: route.connectionId } : {}),
          ...(route.model ? { model: route.model } : {}),
          ...(route.params ? { parameters: route.params } : {}),
          ...(route.prefill ? { prefillCompat: true } : {}),
        };
        if (auxDebugCapture) {
          try {
            auxDebugCapture({
              kind: 'request',
              channel,
              auxConnectionId: route.connectionId,
              auxModelOverride: route.model,
              elapsedMs: null,
              payload: generateReq,
            });
          } catch { /* never crash trigger work for diagnostic plumbing */ }
        }
        try {
          const r = await api.llm.generate(generateReq);
          const out = toStr(r && r.content);
          const elapsed = Date.now() - tStart;
          _logAxLLMMain.info(
            `msgs=${msgs.length} elapsed=${elapsed}ms ` +
              `out_len=${out.length} chatId=${portalChatId ?? '<none>'} ` +
              `mode=${mode} conn=${route.connectionId ?? '<default>'} model=${route.model ?? '<connection>'}`,
          );
          if (auxDebugCapture) {
            try {
              auxDebugCapture({
                kind: 'response',
                channel,
                auxConnectionId: route.connectionId,
                auxModelOverride: route.model,
                elapsedMs: elapsed,
                payload: { content: out },
              });
            } catch { /* */ }
          }
          return JSON.stringify({ success: true, result: out });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          const elapsed = Date.now() - tStart;
          _logAxLLMMain.warn(`failed elapsed=${elapsed}ms: ${errMsg}`);
          if (auxDebugCapture) {
            try {
              auxDebugCapture({
                kind: 'error',
                channel,
                auxConnectionId: route.connectionId,
                auxModelOverride: route.model,
                elapsedMs: elapsed,
                payload: { message: errMsg },
              });
            } catch { /* */ }
          }
          return JSON.stringify({ success: false, result: 'Error: ' + errMsg });
        }
      },
      simpleLLM: async (_id: unknown, prompt: unknown): Promise<{ success: true; result: string } | undefined> => {
        if (!lowLevelAccess) return undefined;
        if (!api.llm?.generate) {
          throw new Error('risu-compat: lua.simpleLLM requires api.llm.generate');
        }
        const r = await api.llm.generate({ messages: [{ role: 'user', content: toStr(prompt) }], ...(auxPrefillCompat ? { prefillCompat: true } : {}) });
        return { success: true, result: toStr(r && r.content) };
      },
      hash: (_id: unknown, value: unknown) => Promise.resolve(sha256Hex(new TextEncoder().encode(toStr(value)))),
      // Falls back to length/4 when host doesn't expose tokens.
      getTokens: async (_id: unknown, value: unknown): Promise<number> => {
        const text = toStr(value);
        if (!api.tokens?.count) {
          return Math.ceil(text.length / 4);
        }
        try {
          return await api.tokens.count(text);
        } catch {
          return Math.ceil(text.length / 4);
        }
      },
      similarity: luaReject('similarity', 'requires vector-store bridge'),
      // Risu parity: scriptings.ts declareAPI('request', ...). Mirrors upstream
      // exactly: no lowLevelAccess -> nil (upstream `return`), every other path
      // resolves JSON and never rejects, so one bad URL cannot kill the trigger.
      request: async (_id: unknown, urlVal: unknown): Promise<string | undefined> => {
        if (!lowLevelAccess) return undefined;
        return _luaRequest(urlVal);
      },
      generateImage: async (
        _id: unknown,
        promptVal: unknown,
        negVal: unknown,
        optionsVal: unknown,
      ): Promise<string> => {
        if (!lowLevelAccess) {
          return 'Error: lowLevelAccess required';
        }
        if (!api.imageGen?.generate) {
          return 'Error: image generation not available on this host';
        }
        try {
          const prompt = toStr(promptVal);
          const negativePrompt = negVal ? toStr(negVal) : undefined;
          let callerParameters: Record<string, unknown> | undefined = undefined;
          if (typeof optionsVal === 'string' && optionsVal.trim().startsWith('{')) {
            try {
              callerParameters = JSON.parse(optionsVal);
            } catch {
              // ignore json parse error
            }
          } else if (typeof optionsVal === 'object' && optionsVal !== null) {
            callerParameters = optionsVal as Record<string, unknown>;
          }

          const { orientation, characters, use_coords, name, ...callerRest } = callerParameters ?? {};
          if (orientation !== undefined && orientation !== 'landscape' && orientation !== 'portrait') {
            return 'Error: Image orientation must be landscape or portrait, received ' + String(orientation);
          }
          if (!isNaiCharacterList(characters)) return 'Error: Image characters must be a list with no gaps or named keys';
          const novelAiRequest = naiCharacterRequest({ characters, use_coords });
          const imageName = typeof name === 'string' && name ? name : undefined;

          const baseParameters: Record<string, unknown> = {};
          if (naiSettings) {
            if (naiSettings.resolution) baseParameters.resolution = naiSettings.resolution;
            if (naiSettings.sampler) baseParameters.sampler = naiSettings.sampler;
            if (typeof naiSettings.steps === 'number') baseParameters.steps = naiSettings.steps;
            if (typeof naiSettings.guidance === 'number') baseParameters.guidance = naiSettings.guidance;
            if (typeof naiSettings.smea === 'boolean') baseParameters.smea = naiSettings.smea;
            if (typeof naiSettings.smeaDyn === 'boolean') baseParameters.smeaDyn = naiSettings.smeaDyn;
            if (typeof naiSettings.seed === 'number') baseParameters.seed = naiSettings.seed;
            if (typeof naiSettings.qualityToggle === 'boolean') baseParameters.qualityToggle = naiSettings.qualityToggle;
            if (typeof naiSettings.ucPreset === 'number') baseParameters.ucPreset = naiSettings.ucPreset;
            if (naiSettings.negativePrompt && !negativePrompt) {
              baseParameters.negativePrompt = naiSettings.negativePrompt;
            }
          }

          const parameters: Record<string, unknown> = { ...baseParameters, ...callerRest };
          if (orientation !== undefined && parameters.resolution !== undefined) parameters.resolution = orientResolution(parameters.resolution, orientation);
          if (typeof parameters.seed === 'number' && parameters.seed < 0) {
            delete parameters.seed;
          }

          const effectiveNegativePrompt = negativePrompt
            ?? (typeof parameters.negativePrompt === 'string' ? parameters.negativePrompt : undefined)
            ?? (naiSettings?.negativePrompt || undefined);

          _logImageGen.info(`generateImage: dispatching prompt="${prompt.slice(0, 100)}" conn=${imageConnectionId ?? '<default>'}`);
          const res = await api.imageGen.generate(prompt, {
            ...(effectiveNegativePrompt !== undefined ? { negativePrompt: effectiveNegativePrompt } : {}),
            ...(imageConnectionId ? { connectionId: imageConnectionId } : {}),
            ...(imageModelOverride ? { model: imageModelOverride } : (naiSettings?.model ? { model: naiSettings.model } : {})),
            ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
            ...(novelAiRequest ? { novelAiRequest } : {}),
          });
          let imageId: string | undefined;
          if (typeof res === 'string') {
            if (res.startsWith('data:')) {
              if (api.images?.uploadFromDataUrl) {
                const up = await api.images.uploadFromDataUrl(res, imageName);
                imageId = typeof up === 'string' ? up : up?.id;
              }
            } else {
              imageId = res;
            }
          } else if (typeof res === 'object' && res !== null) {
            const r = res as { imageId?: string; imageUrl?: string; imageDataUrl?: string };
            if (r.imageId) {
              imageId = r.imageId;
            } else if (r.imageDataUrl && api.images?.uploadFromDataUrl) {
              const up = await api.images.uploadFromDataUrl(r.imageDataUrl, imageName);
              imageId = typeof up === 'string' ? up : up?.id;
            }
          }
          if (imageId) {
            _logImageGen.info(`generateImage: success imageId=${imageId}`);
            return `{{inlay::${imageId}}}`;
          }
          _logImageGen.warn(`generateImage: failed — no image returned`);
          return 'Error: image generation returned no image';
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          _logImageGen.warn(`generateImage: threw — ${msg}`);
          return `Error: image generation failed: ${msg}`;
        }
      },
      // Emits resolved HTML directly. Sentinel wouldn't survive DB write without a re-parse pass.
      getCharacterImageMain: async (_id: unknown) => {
        try {
          if (!characterId) return '';
          const char = await api.characters.get(characterId);
          const imgId = char?.imageId;
          if (!imgId) return '';
          return `<div class="risu-inlay-image"><img src="/api/v1/images/${imgId}" /></div>\n\n`;
        } catch { return ''; }
      },
      // Same shape. Reads active persona avatar.
      getPersonaImageMain: async (_id: unknown) => {
        try {
          if (!api.personas?.getActive) return '';
          const persona = await api.personas.getActive();
          const imgId = persona?.imageId;
          if (!imgId) return '';
          return `<div class="risu-inlay-image"><img src="/api/v1/images/${imgId}" /></div>\n\n`;
        } catch { return ''; }
      },
      loadLoreBooksMain: async (_id: unknown, reserve: unknown) => {
        if (!lowLevelAccess) return undefined;
        if (!api.worldInfo?.resolveForChat) throw new RisuCompatUnsupportedError('loadLoreBooks', 'requires native resolved world info');
        await flush();
        // Native activation and the host's configured lore budget remain authoritative.
        const entries = await api.worldInfo.resolveForChat(typeof reserve === 'number' ? reserve : undefined);
        return JSON.stringify(entries.map(entry => ({ data: entry.content, role: entry.role === 'assistant' ? 'char' : entry.role })));
      },
      getLoreBooksMain: (_id: unknown, search: unknown) => JSON.stringify(
        [...localLore!.get(), ...lorebook.entries].filter(entry => entry.comment === search).map(entry => ({
          ...entry,
          content: toStr(entry.content).includes('{{') ? luaCbs(entry.content) : toStr(entry.content),
          key: Array.isArray(entry.key) ? entry.key.join(', ') : toStr(entry.key),
          insertorder: entry.orderValue ?? entry.insertorder ?? 100,
          alwaysActive: entry.constant ?? entry.alwaysActive ?? false,
        })),
      ),
      upsertLocalLoreBook: (_id: unknown, name: string, content: string, options: Record<string, unknown>) => {
        const { alwaysActive = false, insertOrder = 100, key = '', regex = false, secondKey = '' } = options;
        const entry = { comment: name, content, alwaysActive, insertorder: insertOrder,
          key, secondkey: secondKey, selective: !!secondKey, useRegex: regex, mode: 'normal' } as import('../core/schemas/lorebook.js').LoreBook;
        const pending = opts.copyCharacter ? upsertFrameLocalLore(invocation.localLore!, entry) : localLore!.upsert(entry);
        if (!pending) return;
        pending.catch(() => undefined);
        identityWrites.push(pending);
      },
    };
  }


  const _charNote = makeCharacterNoteApi(api, { characterId, data: data as { characterId?: string } & Record<string, unknown> }, _vars, adoptCharacterLocalLore);
  const {
    getCharacterDesc, setCharacterDesc,
    getPersonaDesc, setPersonaDesc,
    getReplaceGlobalNote, setReplaceGlobalNote,
    getAuthorNote, setAuthorNote,
  } = _charNote;

  const _lore = makeLorebookApi(api, lorebook, adoptCharacterLocalLore);
  const {
    getLorebookCount, getLorebookEntry, getLorebookByIndex, getLorebookByKey,
    getLorebookIndexViaName, getAllLorebooks, getLorebookByName,
    modifyLorebook, modifyLorebookByIndex, createLorebook,
    deleteLorebookByIndex, setLorebookActivation, setLorebookAlwaysActive,
  } = _lore;

  // Risu parity: scriptings.ts declareAPI('request', ...). Rate-limit state is
  // module-scoped inside makeLuaRequest, so every runtime shares one window.
  const _luaRequest = makeLuaRequest({ corsFetch: api.corsFetch });

  const _displayState = makeDisplayStateApi(opts.displayData, opts.requestData);
  const {
    getDisplayState, setDisplayState,
    getRequestState, setRequestState,
    getRequestStateRole, setRequestStateRole,
    getRequestStateLength, getRequestStateMessages,
  } = _displayState;


  function loopTick(): number { return ++loopCounter.value; }
  function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, Math.max(1, Number(ms) || 1))); }

  async function flush(): Promise<boolean> {
    const flog = _logFlush.info;
    // Risu setVar updates live stored state even when a nested call later aborts.
    flog(`START dirty=${dirty.value} varsCache_keys=${Object.keys(varsCache).length} binding=${binding} inherited=${isInheritedVarsCache}`);
    if (Object.keys(varsCache).length > 0) {
      const preview = Object.entries(varsCache).slice(0, 10).map(([k,v]) => `${k}=${JSON.stringify(String(v).slice(0, 40))}`).join(' ');
      flog(`varsCache_sample: ${preview}${Object.keys(varsCache).length > 10 ? ' …' : ''}`);
    }
    const wasDirty = dirty.value;
    if (dirty.value) {
      await saveVars(api, invocation.live!.varsCache, portalChatId);
      invocation.live!.varsFlushed = true;
      flog(`saveVars OK`);
    }
    dirty.value = false;
    await drainChatMutations();
    const writes = await Promise.allSettled(identityWrites.splice(0));
    const errors = writes.filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Lua identity persistence failed');
    flog(`DONE`);
    return wasDirty;
  }

  const controlRuntime = { ..._vars, compare, sleep };
  const publicApi: RisuTriggerRuntime = {
    advanceControl: (effects, index, state) => advanceTriggerControl(effects, index, state, controlRuntime),
    get stopSending() { return invocation.stopSending; },
    set stopSending(v) { invocation.stopSending = !!v; },
    get sendAIprompt() { return sendAIprompt; },
    set sendAIprompt(v) { sendAIprompt = !!v; },
    displayMode, lowLevelAccess, characterId,
    resolve, setVar, getVar, declareLocalVar,
    setResult: (name, value) => setVar(resolve(name, 'value'), value),
    setvarV1, setvarV2, compare, checkConditions, prepareTemplates,
    loopTick, sleep,
    impersonate, systemPrompt, command, cutChat, modifyChat,
    updateGUI, updateChatAt, tokenize, quickSearchChat,
    getLastMessage, getMessageAtIndex, getMessageCount,
    getLastUserMessage, getLastCharMessage, getFirstMessage,
    showAlert, alertInput, alertSelect,
    runLLM, checkSimilarity, runImgGen,
    runTrigger, runCode, runLua,
    extractRegex, regexEffect: (effect) => runRegexEffect(_vars, effect),
    random,
    setCharAt, splitString,
    calculate: (expression, expressionType, outputVar) => calculate(_vars, name => {
      onVarRead?.(name, 'global');
      return globalVarsCache[name] ?? 'null';
    }, expression, expressionType, outputVar),
    collectionEffect: (effect) => runCollectionEffect(_vars, effect),
    getCharacterDesc, setCharacterDesc, getPersonaDesc, setPersonaDesc,
    getReplaceGlobalNote, setReplaceGlobalNote, getAuthorNote, setAuthorNote,
    modifyLorebook, getLorebookByKey, getLorebookCount, getLorebookEntry,
    setLorebookActivation, getLorebookIndexViaName, getAllLorebooks,
    getLorebookByName, getLorebookByIndex, createLorebook,
    modifyLorebookByIndex, deleteLorebookByIndex, setLorebookAlwaysActive,
    getDisplayState, setDisplayState, getRequestState, setRequestState,
    getRequestStateRole, setRequestStateRole, getRequestStateLength,
    getRequestStateMessages,
    flush,
    warnDroppedTriggerCode,
  };

  return publicApi;
}
