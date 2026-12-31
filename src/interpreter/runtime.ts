// Risu parity: triggers.ts, scripts.ts, parser.svelte.ts, scriptings.ts.

import type { HostApi, HostMessage } from './host.js';
import type { DispatchData, RisuTriggerRuntime, ScriptNS, TriggerRuntimeOpts } from './runtime/types.js';
import { RisuCompatUnsupportedError } from '../core/errors.js';
import { sha256Hex } from '../util/sha256.js';
import { buildRisuChatView } from './risu-chat-view.js';
import { makeVarsApi, createTriggerLocalState } from './runtime/vars.js';
import { createLuaTemplateParser, createTriggerTemplateParser } from './runtime/template.js';
import { prepareLuaHostState, type LuaHostState } from './runtime/lua-state.js';
import { LuaCallbackError, type ExecuteOpts } from './lua-engine.js';
import { currentUserId } from './runtime/als.js';
import { hasTriggerTemplate } from '../core/triggers/templates.js';
import { advanceTriggerControl } from '../core/triggers/control-flow.js';
import { runCollectionEffect } from './runtime/arrays-dicts.js';
import { makeChatApi } from './runtime/chat.js';
import { makeCharacterNoteApi } from './runtime/character-note.js';
import { makeLorebookApi } from './runtime/lorebook.js';
import {
  type DispatchContext,
  getDispatchContext,
} from './runtime/dispatch-context.js';
import { loadGlobalVars, loadVars, saveVars } from './runtime/chat-state.js';
import { adoptInvocation, cloneInvocation, commitInvocation, initializeInvocation, invocationHostApi, type TriggerInvocationState } from './runtime/invocation.js';
import { calculate } from './runtime/calc.js';
import { compareValues, compareTriggerCondition } from './runtime/compare.js';
import { unsupported } from './runtime/unsupported.js';
import { LOCAL_LORE_KEY, readLocalLore, upsertLocalLore, createLocalLoreFrame, publishLocalLoreFrame, upsertFrameLocalLore } from './runtime/local-lore.js';
import { loadRuntimeLorebook } from './runtime/load-lorebook.js';
import { createLuaChat } from './runtime/lua-chat.js';
import { createLuaImages } from './runtime/lua-images.js';
import { createLuaLlm } from './runtime/lua-llm.js';
import { resolveModelRouting } from './runtime/model-routing.js';
import { makeDisplayStateApi } from './runtime/display-state.js';
import { makeLuaRequest } from './runtime/request.js';
import { runLLM as _runLLM } from './runtime/llm.js';
import {
  extractRegex,
  runRegexEffect,
  random,
  setCharAt,
  splitString,
} from './runtime/strings-regex.js';
import { toStr } from '../util/coerce.js';
import { envFlag } from '../util/env.js';
import { makeSafeLogger } from '../log/safe-log.js';
import { risuRoleToLumi, lumiRoleToRisu } from '../util/role-coerce.js';

const _logStateChanged    = makeSafeLogger('runtime.stateChanged');
const _logMake            = makeSafeLogger('runtime.makeRisuTriggerRuntime');
const _logTriggercode     = makeSafeLogger('runtime.triggercode');
const _logRunLua          = makeSafeLogger('runtime.runLua');
const _logAlert           = makeSafeLogger('runtime.showAlert');
const _logFlush           = makeSafeLogger('runtime.flush');
const _logLuaPrint        = makeSafeLogger('runtime.lua');

type WasmoonExec = (
  code: string,
  globals: Record<string, unknown>,
  opts: ExecuteOpts & { wasmoonKey: string },
) => Promise<unknown>;
let _wasmoonExec: WasmoonExec | null = null;
export function setWasmoonExecutor(fn: WasmoonExec | null): void { _wasmoonExec = fn; }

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
  // Compiled triggers' options are frozen as JSON, so functions and sets arrive through this context.
  const dispatchCtx: DispatchContext = getDispatchContext() ?? {};
  const binding = toStr(dispatchCtx.binding ?? opts.binding ?? '');
  const portalChatId: string | undefined = opts.chatId ?? dispatchCtx.chatId;
  const rememberOurWrite: ((chatId: string, msgId: string, content: string) => void) | undefined =
    opts.rememberOurWrite ?? dispatchCtx.rememberOurWrite;
  const stateChanged: ((source?: string, index?: unknown) => void) | undefined =
    opts.stateChanged ?? dispatchCtx.stateChanged;
  const routing = resolveModelRouting(opts, dispatchCtx);
  const { auxConnectionId, auxModelOverride, auxParamsWire, submodelConnectionId, submodelModelOverride, submodelParamsWire } = routing;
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

  const preloadedLore = preloaded?.lorebook;
  const { lorebook, timing: loreTiming } = await loadRuntimeLorebook(api, {
    characterId: characterId || data?.characterId,
    preloaded: preloadedLore,
    // A preloaded snapshot carries only the character's own books, so listenEdit
    // chains pass their module lore through opts instead of the dispatch context.
    moduleLorebooks: opts.moduleLorebooks ?? (preloadedLore ? undefined : dispatchCtx.moduleLorebooks),
  });
  const _factoryTotal = Date.now() - _factoryStart;
  // Always emit so we capture per-trigger factory cost in editDisplay chains.
  // The chain creates a fresh runtime per trigger; with 16 triggers and an
  // IPC cost per await, even "fast" individual factories add up to seconds.
  // src= field tells you which preload path actually fired (preloaded vs.
  // fetched vs. inherited from a parent runTrigger).
  _logMake.info(
    `factory.timing total=${_factoryTotal}ms vars=${_tVars}ms (src=${_varsSrc}) ` +
      `msgs=${_tMsgs}ms (n=${_msgsCount} src=${_msgsSrc}) chars.get=${loreTiming.characterMs}ms ` +
      `lore=${loreTiming.loreMs}ms (books=${loreTiming.books} entries=${loreTiming.entries} src=${loreTiming.source}) ` +
      `inherited=${isInheritedVarsCache} chatId=${portalChatId ?? '<none>'} ` +
      `binding=${binding} characterId=${characterId ?? '<none>'}`,
  );

  const luaChat = createLuaChat({
    api,
    messages: messagesCache,
    shared: opts.luaChat,
    chatId: portalChatId,
    rememberOurWrite,
    onMessageRead: opts.onMessageRead,
  });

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
    onStoredWrite: () => { invocation.live!.varsCache = varsCache; invocation.varChanged = true; },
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
    await luaChat.drain();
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

  async function runLLM(value: unknown, model: string, streaming?: boolean, failureText?: string): Promise<string> {
    await prepareTemplates();
    return _runLLM(api, { ...routing, parseTemplate: text => resolve(text, 'value') }, value, model, streaming, failureText);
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
    const calls = invocation.recursiveCount ?? 0;
    if (calls >= 10 && !lowLevelAccess) return;
    invocation.recursiveCount = calls + 1;
    await luaChat.drain();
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
    const verbose = envFlag('RISU_COMPAT_VERBOSE');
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
    function luaReject(name: string, reason: string): () => Promise<never> {
      return function () {
        return Promise.reject(new Error('risu-compat: lua.' + name + ' unavailable: ' + reason));
      };
    }
    function writeVariable(key: unknown, value: unknown): true | undefined {
      const name = toStr(key);
      const text = value == null ? null : toStr(value);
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
      ...luaChat.globals,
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
      getCharacterLastMessage: (_id: unknown) => { opts.onMessageRead?.(); return getLastCharMessage(selectedGreetingText()); },
      getUserLastMessage: (_id: unknown) => { opts.onMessageRead?.(); return getLastUserMessage(''); },
      ...createLuaLlm({ api, lowLevelAccess, chatId: portalChatId, routing }),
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
      ...createLuaImages({ api, lowLevelAccess, characterId, routing }),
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
          content: hasTriggerTemplate(toStr(entry.content)) ? luaCbs(entry.content) : toStr(entry.content),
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
    await luaChat.drain();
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
