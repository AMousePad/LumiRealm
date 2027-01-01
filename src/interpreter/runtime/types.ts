import type { TriggerControlState } from '../../core/triggers/control-flow.js';
import type { TriggerEffect } from '../../core/schemas/triggerscript.js';
import type { AuxSamplerOverrides, NaiSettings } from '../../state/settings/settings-store.js';
import type { HostApi, HostMessage } from '../host.js';
import type { AuxDebugCaptureEvent } from './dispatch-context.js';
import type { TriggerInvocationState } from './invocation.js';
import type { LocalLoreAccess } from './local-lore.js';
import type { LorebookCache } from './lorebook.js';
import type { LuaHostState } from './lua-state.js';
import type { TriggerTemplateContext } from './template.js';
import type { TriggerLocalState } from './vars.js';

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

/**
 * Pre-fetched snapshot of chat-state data the runtime would otherwise pull
 * via Spindle IPC. Used by `runListenEditChain` to share one snapshot across
 * all triggers in the same chain (Risu invariant: "fresh Lua state per
 * trigger" still holds; only the *data* it sees is shared).
 *
 * Each field is independently optional , pass only what you've fetched.
 * Unfilled fields fall through to the per-runtime IPC path as before.
 */
export interface TriggerRuntimePreloaded {
  /** Output of `loadVars(api)` — `$`-prefixed internal key shape. */
  readonly varsCache?: Record<string, string | null>;
  /** Risu's application-global chat variables (Lumiverse macro_variables.global). */
  readonly globalVars?: Readonly<Record<string, string | null>>;
  readonly scriptstateDefaults?: Readonly<Record<string, string>>;
  /** Output of `api.chat.getMessages()` — pre-Risu-frame-shift. Same shape
   *  the runtime would receive from Spindle directly. */
  readonly messagesRaw?: readonly HostMessage[];
  /** Pre-built lorebook cache — { entries, primaryBookId }. */
  readonly lorebook?: LorebookCache;
  readonly luaState?: LuaHostState;
}

export interface TriggerRuntimeOpts {
  readonly localLore?: LocalLoreAccess;
  readonly copyCharacter?: boolean;
  readonly luaSignal?: AbortSignal;
  /** runScripted shares its chat across modes; runTrigger supplies a copied invocation instead. */
  readonly luaChat?: {
    readonly messages: HostMessage[];
    readonly firstMessage?: string | undefined;
    enqueue?: (operation: () => Promise<void>) => Promise<void>;
    persistence?: Pick<HostApi['chat'], 'sendMessage' | 'editMessage' | 'deleteMessage'>;
  };
  readonly invocationState?: TriggerInvocationState;
  readonly displayMode?: boolean;
  readonly displayData?: string;
  readonly requestData?: readonly {
    readonly role: string;
    readonly content: string;
  }[];
  readonly lowLevelAccess?: boolean;
  readonly characterId?: string | null;
  readonly binding?: string;
  readonly chatId?: string;
  /** Pre-fetched chat-state snapshot — see `TriggerRuntimePreloaded`. */
  readonly preloaded?: TriggerRuntimePreloaded;
  /** Frontend display hooks use live chat state, as in Risu's runScripted. */
  readonly luaVariables?: {
    get(name: string, scope: 'chat' | 'global'): string;
    set(name: string, value: string): boolean | void;
    flush(): void | Promise<void>;
  };
  readonly localState?: TriggerLocalState;
  readonly moduleLorebooks?: readonly unknown[];
  // Backend uses this to filter MESSAGE_EDITED self-echoes from Lua setChat.
  readonly rememberOurWrite?: (chatId: string, msgId: string, content: string) => void;
  readonly stateChanged?: (source?: string, index?: unknown) => void;
  readonly auxConnectionId?: string | null;
  readonly auxModelOverride?: string | null;
  readonly auxSamplers?: AuxSamplerOverrides;
  readonly submodelConnectionId?: string | null;
  readonly submodelModelOverride?: string | null;
  readonly submodelSamplers?: AuxSamplerOverrides;
  readonly auxPrefillCompat?: boolean;
  readonly submodelPrefillCompat?: boolean;
  readonly imageConnectionId?: string | null;
  readonly imageModelOverride?: string | null;
  readonly naiSettings?: NaiSettings;
  readonly auxDebugCapture?: (event: AuxDebugCaptureEvent) => void;
  /** Backs Lua `cbs(value)`. Used by listenEdit chains that don't run
   *  inside a dispatch-context window. */
  readonly resolveTemplate?: (text: string) => Promise<string>;
  readonly templateContext?: TriggerTemplateContext;
  readonly luaTemplate?: (text: string) => string;
  /** FE display dep recording: reports Lua-side var reads (getChatVar/getState/
   *  getGlobalVar) that the CBS recorder cannot see. */
  readonly onVarRead?: (name: string, scope: 'chat' | 'global') => void;
  readonly onMessageRead?: () => void;
}

export interface DispatchData {
  content?: string;
  message?: string;
  text?: string;
  characterId?: string;
  characterName?: string;
  userName?: string;
  [k: string]: unknown;
}

export interface ScriptNS {
  require(name: string): Promise<unknown>;
}
