import { basicTriggerContext } from '../helpers/trigger-runtime.js';
import { frontendExecutorFor } from '../helpers/frontend-executor.js';
import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import {
  createLumiInterceptors,
  type CreateLumiInterceptorsDeps,
} from '../../src/interceptors/lumi-hooks.js';
import type { ActiveCard } from '../../src/interpreter/dispatch.js';
import type { StoredRisuCard } from '../../src/core/payload/types.js';
import { DEFAULT_SETTINGS } from '../../src/state/settings/settings-store.js';
import { resetMacroInterceptorCache } from '../../src/state/chat/macro-interceptor-cache.js';
import { resetListenEditPreloadCache } from '../../src/interpreter/listenedit-preload.js';
import { mapLoreBookEntry } from '../../src/core/mappers/lorebook.js';
import { computeEntrySourceHash } from '../../src/core/mappers/lorebook-hash.js';
import { convertCharacterBook } from '../../src/core/charx/module.js';
import { loreBookSchema } from '../../src/core/schemas/lorebook.js';
import { invalidateLocalLore } from '../../src/state/lorebook/local-lore.js';
import { clearDecoratorBuffers, setDecoratorBuffers } from '../../src/interpreter/decorator-buffers.js';

interface CapturedHandlers {
  macroInterceptor: ((ctx: unknown) => Promise<unknown>) | null;
  macroPriority: number | undefined;
  macroOptions?: Readonly<Record<string, unknown>> | undefined;
  messageContentProcessor: ((ctx: unknown) => Promise<{ content?: string } | void>) | null;
  mcpPriority: number | undefined;
  interceptor: ((messages: unknown[], context: unknown) => Promise<unknown>) | null;
  interceptorPriority: number | undefined;
  worldInfoInterceptor: ((ctx: unknown) => Promise<unknown>) | null;
  worldInfoPriority: number | undefined;
  contextHandler: ((ctx: unknown) => Promise<unknown>) | null;
  contextPriority: number | undefined;
  contextOptions: Readonly<Record<string, unknown>> | undefined;
}

interface SpindleStub {
  chatsGetCalls: Array<{ chatId: string; userId: string }>;
  chatsUpdateCalls: Array<{ chatId: string; metadata: unknown; userId: string }>;
  chatsGetReturn: ((chatId: string, userId: string) => unknown) | null;
  chatsUpdateReturn: unknown;
}

function setupSpindle(stub: SpindleStub, captured: CapturedHandlers, owned = false): void {
  invalidateLocalLore();
  (globalThis as unknown as { spindle: unknown }).spindle = {
    ...(owned ? { host: { capabilities: { 'owned-preset-evaluation-v1': 2 } } } : {}),
    userStorage: { getJson: async () => null },
    registerMacroInterceptor(handler: typeof captured.macroInterceptor, priority?: number, options?: Readonly<Record<string, unknown>>) {
      captured.macroInterceptor = handler;
      captured.macroPriority = priority;
      captured.macroOptions = options;
    },
    registerMessageContentProcessor(handler: typeof captured.messageContentProcessor, priority?: number) {
      captured.messageContentProcessor = handler;
      captured.mcpPriority = priority;
    },
    registerInterceptor(handler: typeof captured.interceptor, priority?: number) {
      captured.interceptor = handler;
      captured.interceptorPriority = priority;
    },
    registerWorldInfoInterceptor(handler: typeof captured.worldInfoInterceptor, priority?: number) {
      captured.worldInfoInterceptor = handler;
      captured.worldInfoPriority = priority;
    },
    registerContextHandler(
      handler: typeof captured.contextHandler,
      priority?: number,
      options?: Readonly<Record<string, unknown>>,
    ) {
      captured.contextHandler = handler;
      captured.contextPriority = priority;
      captured.contextOptions = options;
    },
    generate: { raw: async () => ({ content: '' }) },
    chats: {
      get: async (chatId: string, userId: string) => {
        stub.chatsGetCalls.push({ chatId, userId });
        return stub.chatsGetReturn ? stub.chatsGetReturn(chatId, userId) : { id: chatId, metadata: {} };
      },
      update: async (chatId: string, input: { metadata?: unknown }, userId: string) => {
        stub.chatsUpdateCalls.push({ chatId, metadata: input.metadata, userId });
        return stub.chatsUpdateReturn;
      },
    },
  };
}

function teardownSpindle(): void {
  delete (globalThis as unknown as { spindle?: unknown }).spindle;
}

interface MockState {
  warns: string[];
  infos: string[];
  errors: string[];
  ensureCalls: Array<{ chatId: string; characterId: string | null; userId: string | undefined }>;
  captureCalls: Array<{ userId: string | undefined; where: string }>;
  resolveCalls: Array<{ template: string; chatId: string; opts?: { cbsContext?: boolean } }>;
  resolveManyCalls: Array<{ templates: readonly string[]; chatId: string }>;
  messageVarCalls: Array<{ chatId: string; characterId: string; userId: string }>;
}

function makeCapturedHandlers(): CapturedHandlers {
  return {
    macroInterceptor: null,
    macroPriority: undefined,
    messageContentProcessor: null,
    mcpPriority: undefined,
    interceptor: null,
    interceptorPriority: undefined,
    worldInfoInterceptor: null,
    worldInfoPriority: undefined,
    contextHandler: null,
    contextPriority: undefined,
    contextOptions: undefined,
  };
}

function makeSpindleStub(overrides?: Partial<SpindleStub>): SpindleStub {
  return {
    chatsGetCalls: [],
    chatsUpdateCalls: [],
    chatsGetReturn: null,
    chatsUpdateReturn: null,
    ...(overrides ?? {}),
  };
}

function makeStubActiveCard(characterId = 'char-1'): ActiveCard {
  const card = {
    character_id: characterId,
    asset_index: {},
    emotion_index: {},
    regex_scripts: [],
    risuPayload: {
      requires: { lua: false, lowLevelAccess: false, hostFeatures: [] },
      triggers: [],
      lua_scripts: [],
      scriptstate_defaults: {},
      background_html: null,
      module_background_embedding: '',
      utility_bot: false,
      at_actions: [],
      translator_version: '0.0.0',
      extra: {},
    },
  } as unknown as StoredRisuCard;
  return {
    card,
    chatId: 'chat-1',
    ownerUserId: 'user-1',
    characterWorldBookIds: ['book-1'],
    lumirealm: { user_overrides: {}, default_variables_overrides: {} } as unknown as ActiveCard['lumirealm'],
  } as unknown as ActiveCard;
}

function worldInfoEntry(
  id: string,
  patch: Partial<{
    disabled: boolean;
    comment: string;
    key: readonly string[];
    keysecondary: readonly string[];
    content: string;
    priority: number;
    extensions: Readonly<Record<string, unknown>>;
    book_source: string;
  }> = {},
) {
  return {
    id,
    disabled: false,
    comment: id,
    key: [],
    keysecondary: [],
    content: `${id} content`,
    priority: 0,
    extensions: {},
    book_source: 'character',
    ...patch,
  };
}

function worldInfoMessage(
  id: string,
  content: string,
  patch: Partial<{
    role: 'system' | 'user' | 'assistant';
    is_user: boolean;
    is_greeting: boolean;
    greeting_index: number;
  }> = {},
) {
  return {
    id,
    role: 'user' as const,
    content,
    is_user: true,
    is_greeting: false,
    ...patch,
  };
}

function macroEnv() {
  return {
    chat: { id: 'chat-1' },
    character: { name: 'X' },
    names: { user: 'Alice', char: 'X' },
    variables: { local: {}, global: {}, chat: {} },
    system: {},
  };
}

function makeMockDeps(overrides?: Partial<CreateLumiInterceptorsDeps>): {
  deps: CreateLumiInterceptorsDeps;
  state: MockState;
} {
  const state: MockState = {
    warns: [],
    infos: [],
    errors: [],
    ensureCalls: [],
    captureCalls: [],
    resolveCalls: [],
    resolveManyCalls: [],
    messageVarCalls: [],
  };
  const deps: CreateLumiInterceptorsDeps = {
    executeFrontend: frontendExecutorFor(chatId => deps.activeCardByChat.get(chatId)),
    activeCardByChat: new Map(),
    captureUserId: (userId, where) => {
      state.captureCalls.push({ userId, where });
    },
    ensureActiveCardForChat: async (chatId, characterId, userId) => {
      state.ensureCalls.push({ chatId, characterId, userId });
      return null;
    },
    getCachedSettingsSync: () => DEFAULT_SETTINGS,
    modulesByNamespaceFromCard: () => null,
    prepareTriggerContext: basicTriggerContext,
    resolveReadonly: async (template, chatId, _characterId, _userId, opts) => {
      state.resolveCalls.push({ template, chatId, ...(opts ? { opts } : {}) });
      return template;
    },
    resolveReadonlyMany: async (templates, chatId) => {
      state.resolveManyCalls.push({ templates, chatId });
      return templates;
    },
    runMessageVarPass: async (chatId, characterId, userId) => {
      state.messageVarCalls.push({ chatId, characterId, userId });
    },
    runBinding: async () => ({ stopSending: false }),
    log: {
      info: (m) => { state.infos.push(m); },
      warn: (m) => { state.warns.push(m); },
      error: (m) => { state.errors.push(m); },
      trace: () => undefined,
      debug: () => undefined,
    },
    errMsg: (e) => e instanceof Error ? e.message : String(e),
    isPromptRegexAuthoritative: () => false,
    dispatchPromptRegex: async (_prebuilt, _scripts, messages) => ({ ok: false, changed: false, messages }),
    ...(overrides ?? {}),
  };
  return { deps, state };
}

describe('createLumiInterceptors', () => {
  let captured: CapturedHandlers;
  let stub: SpindleStub;

  beforeEach(() => {
    captured = makeCapturedHandlers();
    stub = makeSpindleStub();
  });

  afterEach(() => {
    resetMacroInterceptorCache();
    resetListenEditPreloadCache();
    teardownSpindle();
  });

  test('registerAll wires all five handlers at priority=100', () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    expect(captured.macroInterceptor).not.toBeNull();
    expect(captured.macroPriority).toBe(100);
    expect(captured.macroOptions).toEqual({ handlesOwnedSources: true });
    expect(captured.messageContentProcessor).not.toBeNull();
    expect(captured.mcpPriority).toBe(100);
    expect(captured.interceptor).not.toBeNull();
    expect(captured.interceptorPriority).toBe(100);
    expect(captured.worldInfoInterceptor).not.toBeNull();
    expect(captured.worldInfoPriority).toBe(100);
    expect(captured.contextHandler).not.toBeNull();
    expect(captured.contextPriority).toBe(100);
    expect(captured.contextOptions).toEqual({ timeoutMs: 30_000, required: true });
  });

  test('macroInterceptor: passthrough when template lacks {{', async () => {
    setupSpindle(stub, captured);
    const { deps, state } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const result = await captured.macroInterceptor!({
      template: 'plain text no macros',
      env: { chat: { id: 'chat-1' } },
      commit: false,
      phase: 'display',
      userId: 'user-1',
    });
    expect(result).toBeUndefined();
    expect(state.captureCalls.length).toBe(0);
  });

  test('runCurrentChatFunction loads card defaults before the first history frame on a cold worker', async () => {
    setupSpindle(stub, captured, true);
    const active = makeStubActiveCard();
    Object.assign(active.card.risuPayload.scriptstate_defaults, { who: 'Aria' });
    const calls: unknown[] = [];
    const { deps } = makeMockDeps({ ensureActiveCardForChat: async (...args) => {
      calls.push(args);
      deps.activeCardByChat.set('chat-1', active);
      return active;
    } });
    createLumiInterceptors(deps).registerAll();
    const ctx = {
      template: '', commit: false, phase: 'prompt', userId: 'user-1',
      sourceHint: 'prompt_source:preset_history', sourceOwner: { extensionIdentifier: 'lumirealm' },
      env: { ...macroEnv(), extra: { characterId: 'char-1', presetHistoryFrame: true,
        presetHistoryTurns: [{ role: 'user', content: 'Hi {{getvar::who}}' }] } },
    };
    for (let i = 0; i < 2; i++) {
      expect(await captured.macroInterceptor!(ctx)).toMatchObject({
        history: { turns: [{ role: 'user', content: 'Hi Aria' }] },
      });
    }
    expect(calls).toEqual([['chat-1', 'char-1', 'user-1']]);
    expect(stub.chatsUpdateCalls).toEqual([]);
  });

  test('getChatVar keeps character defaults when world book invalidation evicts the card between blocks', async () => {
    setupSpindle(stub, captured, true);
    const active = makeStubActiveCard();
    Object.assign(active.card.risuPayload.scriptstate_defaults, { who: 'Aria' });
    const calls: unknown[] = [];
    const { deps } = makeMockDeps({ ensureActiveCardForChat: async (...args) => {
      calls.push(args);
      deps.activeCardByChat.set('chat-1', active);
      return active;
    } });
    createLumiInterceptors(deps).registerAll();
    const read = (commit: boolean, preserveMessageSource: boolean) => captured.macroInterceptor!({
      template: '{{getvar::who}}/{{getvar::only}}', commit, phase: 'prompt', userId: 'user-1',
      sourceHint: 'prompt_source:preset_block', sourceOwner: { extensionIdentifier: 'lumirealm' },
      env: { ...macroEnv(), extra: { characterId: 'char-1', preserveMessageSource,
        presetMetadata: { lumirealm: { mode: 'owned-verbatim', prompt_owner: true,
          defaultVariables: 'who=Preset\nonly=Default' } } } },
    });
    expect(await read(false, false)).toBe('Preset/Default');
    expect(calls).toEqual([]);
    deps.activeCardByChat.set('chat-1', active);
    expect(await read(false, true)).toBe('Aria/Default');
    for (const commit of [false, true]) {
      deps.activeCardByChat.delete('chat-1');
      expect(await read(commit, true)).toBe('Aria/Default');
      expect(await read(commit, true)).toBe('Aria/Default');
    }
    expect(calls).toEqual([['chat-1', 'char-1', 'user-1'], ['chat-1', 'char-1', 'user-1']]);
    expect(stub.chatsUpdateCalls).toEqual([]);
  });

  test('macroInterceptor: accepts plain character prompt sources', async () => {
    setupSpindle(stub, captured);
    const { deps, state } = makeMockDeps();
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    createLumiInterceptors(deps).registerAll();

    const result = await captured.macroInterceptor!({
      template: 'plain character text',
      sourceHint: 'prompt_source:character.description',
      env: macroEnv(),
      commit: true,
      phase: 'prompt',
      userId: 'user-1',
    }) as unknown as { text: string };

    expect(result.text).toBe('plain character text');
    expect(state.captureCalls).toEqual([{ userId: 'user-1', where: 'macroInterceptor' }]);
  });

  test('macroInterceptor: warns and skips when chat has no active card', async () => {
    setupSpindle(stub, captured);
    const { deps, state } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const result = await captured.macroInterceptor!({
      template: 'before {{user}} after',
      env: { chat: { id: 'chat-orphan' } },
      commit: false,
      phase: 'display',
      userId: 'user-1',
    });
    expect(result).toBeUndefined();
    expect(state.captureCalls).toEqual([{ userId: 'user-1', where: 'macroInterceptor' }]);
    expect(state.warns.some((w) => w.includes('path=no_active_card'))).toBe(true);
  });

  test('macroInterceptor: warns owner_mismatch when ctx.userId differs from active.ownerUserId', async () => {
    setupSpindle(stub, captured);
    const { deps, state } = makeMockDeps();
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    createLumiInterceptors(deps).registerAll();
    const result = await captured.macroInterceptor!({
      template: '{{user}}',
      env: macroEnv(),
      commit: false,
      phase: 'display',
      userId: 'user-2',
    });
    expect(result).toBeUndefined();
    expect(state.warns.some((w) => w.includes('path=owner_mismatch'))).toBe(true);
  });

  test('macroInterceptor: Risu structural blocks stay on the Risu evaluator path', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    createLumiInterceptors(deps).registerAll();
    const result = await captured.macroInterceptor!({
      template: '{{#if 1}}raw Risu{{/if}}',
      env: macroEnv(),
      commit: true,
      phase: 'prompt',
      userId: 'user-1',
    }) as unknown as { text: string };
    expect(result.text).toContain('Risu');
    expect(result.text).not.toContain('{{');
  });

  test('contextHandler: runs input then start bindings and returns the context unchanged', async () => {
    setupSpindle(stub, captured);
    const order: string[] = [];
    const { deps } = makeMockDeps({
      runBinding: async (_active, _chatId, binding) => {
        order.push(binding);
        return { stopSending: false };
      },
    });
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    createLumiInterceptors(deps).registerAll();

    const input = {
      chatId: 'chat-1',
      userId: 'user-1',
      generationType: 'normal',
      dryRun: false,
    };
    const result = await captured.contextHandler!(input);

    expect(result).toBe(input);
    expect(order).toEqual(['input', 'start']);
  });

  test('messageContentProcessor: returns undefined when ensureActiveCardForChat returns null', async () => {
    setupSpindle(stub, captured);
    const { deps, state } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const result = await captured.messageContentProcessor!({
      chatId: 'chat-not-lumirealm',
      messageId: 'msg-1',
      content: 'hello',
      isUser: false,
      origin: 'create',
      userId: 'user-1',
    });
    expect(result).toBeUndefined();
    expect(state.ensureCalls).toEqual([
      { chatId: 'chat-not-lumirealm', characterId: null, userId: 'user-1' },
    ]);
  });

  test('messageContentProcessor: does not run editoutput actions on user writes', async () => {
    setupSpindle(stub, captured);
    (globalThis as unknown as {
      spindle: { chat: { getMessages: () => Promise<unknown[]> } };
    }).spindle.chat = {
      getMessages: async () => [
        { id: 'prior', role: 'assistant', content: 'TOKEN' },
      ],
    };
    const active = makeStubActiveCard();
    (active.card.risuPayload as { at_actions: unknown }).at_actions = [{
      action: 'repeat_back',
      script: { in: 'TOKEN', out: '@@repeat_back end' },
      flag: 'g',
      phase: 'editoutput',
      order: 0,
    }] as never;
    const { deps } = makeMockDeps({
      ensureActiveCardForChat: async () => active,
    });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();

    const userResult = await captured.messageContentProcessor!({
      chatId: 'chat-1',
      content: 'fresh',
      isUser: true,
      origin: 'create',
      userId: 'user-1',
    });
    const assistantResult = await captured.messageContentProcessor!({
      chatId: 'chat-1',
      content: 'fresh',
      isUser: false,
      origin: 'create',
      userId: 'user-1',
    });

    expect(userResult).toBeUndefined();
    expect(assistantResult).toEqual({ content: 'freshTOKEN' });
  });

  test('interceptor: inject_at content has its macros evaluated', async () => {
    setupSpindle(stub, captured);
    Object.assign((globalThis as unknown as { spindle: object }).spindle, {
      characters: { get: async () => ({ description: 'DESC' }) },
      personas: { getActive: async () => null },
    });
    const { deps } = makeMockDeps({
      resolveReadonlyMany: async (templates) => templates.map((text) => text.replaceAll('{{char}}', 'X')),
    });
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    createLumiInterceptors(deps).registerAll();
    setDecoratorBuffers('chat-1', {
      injectAt: [{ entryId: 'e', loc: 'description', operation: 'append', content: 'about {{char}}', param: '' }],
      positionPt: {},
    });
    try {
      const result = await captured.interceptor!(
        [{ role: 'system', content: 'DESC' }],
        { chatId: 'chat-1', characterId: 'char-1', userId: 'user-1', generationType: 'normal' },
      );
      expect(result).toEqual([{ role: 'system', content: 'DESC about X' }]);
    } finally {
      clearDecoratorBuffers('chat-1');
    }
  });

  test('dry-run strips setvar only from the request without saving messages or invoking mutating triggers', async () => {
    setupSpindle(stub, captured);
    const { deps, state } = makeMockDeps({ executeFrontend: async () => { throw new Error('unexpected trigger'); } });
    const active = makeStubActiveCard();
    (active.card.risuPayload.triggers as unknown[]).push({ effect: [] });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const messages = [{ role: 'user' as const, content: 'Hi{{setvar::x::new}}' }];
    for (const flags of [{ isDryRun: true }, { dryRun: true }]) {
      const out = await captured.interceptor!(messages, {
        chatId: 'chat-1', userId: 'user-1', generationType: 'normal', ...flags,
      });
      expect(out).toMatchObject([{ content: 'Hi' }]);
    }
    expect(messages[0]?.content).toBe('Hi{{setvar::x::new}}');
    expect(state.messageVarCalls).toEqual([]);
    expect(stub.chatsUpdateCalls).toEqual([]);
  });

  test('runCurrentChatFunction strips writes in stored turns only for an owned preset', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    createLumiInterceptors(deps).registerAll();
    const messages = [
      { role: 'system', content: 'Rule{{setvar::x::1}}' },
      { role: 'assistant', content: 'Welcome{{setvar::x::2}}', __isChatHistory: true, __isHistoryGreeting: true },
      { role: 'user', content: 'Hi{{setvar::x::3}}', __isChatHistory: true },
    ];
    const out = await captured.interceptor!(messages, {
      chatId: 'chat-1', userId: 'user-1', generationType: 'normal', isDryRun: true,
      presetMetadata: { mode: 'owned-verbatim', prompt_owner: true },
    });
    expect(out).toMatchObject([messages[0], messages[1], { content: 'Hi' }]);
  });

  test('interceptor: passthrough when chatId missing', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const messages = [{ role: 'user' as const, content: 'hi' }];
    const result = await captured.interceptor!(messages, { chatId: null });
    expect(result).toBe(messages);
  });

  test('interceptor: passthrough when the chat has no active card', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const messages = [{ role: 'user' as const, content: 'hi' }];
    const result = await captured.interceptor!(messages, { chatId: 'chat-cold', generationType: 'normal' });
    expect(result).toBe(messages);
  });

  test('worldInfoInterceptor: empty entries produces no spindle.chats.update', async () => {
    setupSpindle(stub, captured);
    stub.chatsGetReturn = () => ({ metadata: { macro_variables: { local: {} } } });
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    await captured.worldInfoInterceptor!({
      chatId: 'chat-1',
      userId: 'user-1',
      entries: [],
      messages: [],
      chatTurn: 0,
      chatMetadata: {},
    });
    expect(stub.chatsUpdateCalls.length).toBe(0);
  });

  test('loadLoreBookV3Prompt counts an empty greeting once for gates but omits it from the keyword scan', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const row = (id: string, gate: string) => worldInfoEntry(id, {
      content: '@@' + gate + '\nBody', key: ['dragon'], extensions: { _risu_source_hash: 'stamp' },
    });
    const run = (messages: ReturnType<typeof worldInfoMessage>[], ownsPreset = true, activeGreetingIndex = 0) =>
      captured.worldInfoInterceptor!({
        chatId: 'chat-1', ownsPreset, messages, chatTurn: messages.length, chatMetadata: { activeGreetingIndex },
        activationSettings: { globalScanDepth: 5 },
        entries: [row('after', 'activate_only_after 2'), row('cycle', 'activate_only_every 2'),
          row('never', 'activate_only_every 0'), row('initial', 'is_greeting 0')],
      });
    const user = worldInfoMessage('1', 'dragon');
    const first = worldInfoMessage('0', 'hello', { role: 'assistant', is_user: false, is_greeting: true, greeting_index: 0 });
    for (const messages of [[user], [first, user]]) {
      const result = await run(messages);
      expect(result).toMatchObject({ disabled: ['never'] });
      expect(result).toHaveProperty('mutated.0.scan.excludeGreeting', true);
    }
    expect(await run([])).toMatchObject({ disabled: ['after', 'cycle', 'never'] });
    expect(await run([user, user])).toMatchObject({ disabled: ['cycle', 'never'] });
    expect(await run([user], true, 1)).toMatchObject({ disabled: ['never', 'initial'] });
    expect(await run([user], false)).toMatchObject({ disabled: ['never', 'initial'] });
  });

  test('loadLoreBookV3Prompt applies force after timing gates for eligible owned rows', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const row = (id: string, directives: string, key = 'dragon', alwaysActive = false) =>
      mapLoreBookEntry(loreBookSchema.parse({
        key, alwaysActive, secondkey: '', selective: false, insertorder: 10, comment: id, mode: 'normal',
        content: directives + '\nFound',
      }), 'book', new Map(), 0, () => id);
    const gate = '@@activate_only_every 2';
    const forced = gate + '\n@@activate';
    const entries = [
      row('explicit', forced), row('blank', '@@activate', ''), row('constant', gate, '', true),
      row('always', forced, '', true), row('first', '@@activate\n' + gate),
      row('once', '@@activate\n@@dont_activate_after_match'),
      row('again', '@@dont_activate_after_match\n@@activate'),
      { ...row('disabled', forced), disabled: true },
    ];
    const run = (ownsPreset: boolean) => captured.worldInfoInterceptor!({
      chatId: 'chat-1', ownsPreset, messages: [worldInfoMessage('1', 'M1'), worldInfoMessage('2', 'dragon')],
      chatTurn: 2, chatMetadata: { chat_variables: { __internal_da_once: 'true', __internal_da_again: 'true' } },
      activationSettings: { globalScanDepth: 5 }, entries,
    });
    expect(await run(true)).toMatchObject({ disabled: ['blank', 'constant', 'once'] });
    expect(await run(false)).toMatchObject({ disabled: ['explicit', 'constant', 'always', 'first', 'once'] });
  });

  test('loadLoreBookV3Prompt defers probability rolls while preserving forced and sticky activation', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const stamped = { _risu_source_hash: 'stamp' };
    const entry = { id: 'zero', content: 'FIRST', constant: true, key: [], keysecondary: [],
      probability: 0, use_probability: true, extensions: stamped };
    const ctx = {
      chatId: 'chat-1', messages: [], chatTurn: 0, chatMetadata: { chat_variables: { __internal_ka_sticky: 'true' } },
      activationSettings: { globalScanDepth: null, maxRecursionPasses: 3 },
      entries: [
        entry,
        { ...entry, id: 'retry', probability: 20 },
        { ...entry, id: 'sticky', content: '@@keep_activate_after_match\nSticky', probability: 20 },
        { ...entry, id: 'full', probability: 100 },
        { ...entry, id: 'forced', extensions: { ...stamped, _risu_force_activate: true } },
        { ...entry, id: 'native', extensions: {}, content: 'Native' },
        { ...entry, id: 'inactive-setting', use_probability: false },
      ],
    };
    const roll = spyOn(Math, 'random').mockReturnValue(0.8);
    try {
      const result = await captured.worldInfoInterceptor!({ ...ctx, ownsPreset: true });
      expect(result).toMatchObject({ disabled: ['zero'], forced: ['sticky', 'forced'] });
      expect(roll).not.toHaveBeenCalled();
    } finally {
      roll.mockRestore();
    }
    expect(await captured.worldInfoInterceptor!(ctx)).not.toHaveProperty('disabled');
  });

  test('sendChat shares ordinary lore across repeated book blocks but leaves description wrappers independent', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const row = { ...worldInfoEntry('book', { extensions: { _risu_source_hash: 'source' } }), position: 0 };
    const result = await captured.worldInfoInterceptor!({
      chatId: 'chat-1', ownsPreset: true, messages: [], chatTurn: 0, chatMetadata: {},
      activationSettings: { globalScanDepth: 5 },
      entries: [row, { ...row, id: 'desc', extensions: { ...row.extensions, _risu_description_side: 'before' } }],
    }) as { mutated: { placement: unknown }[] };
    expect(result.mutated.map(m => m.placement)).toEqual([
      { type: 'preset_block', marker: 'world_info_before', side: 'before', shared: true },
      { type: 'preset_block', marker: 'char_description', side: 'before', prepend: true },
    ]);
  });

  test('worldInfoInterceptor: requests insertion output order only for imported lore', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const imported = { id: 'imported', disabled: false, comment: '', content: 'Profile',
      key: [], keysecondary: [], priority: 300, extensions: { _risu_source_hash: 'source' } };
    const result = await captured.worldInfoInterceptor!({
      chatId: 'chat-1', entries: [imported, { ...imported, id: 'native', extensions: {} }],
      messages: [], chatTurn: 0, chatMetadata: {},
      activationSettings: { globalScanDepth: null, maxRecursionPasses: 0 },
    });
    expect(result).toEqual({ mutated: [{ id: 'imported', outputOrder: 'insertion' }] });
    expect(imported).not.toHaveProperty('outputOrder');
  });

  test('worldInfoInterceptor: keeps all required groups and computes the Risu slice before sending it to the host', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const entry = { id: 'imported', content: '@@additional_keys castle, forest\n@@additional_keys moon\nLore',
      key: ['dragon'], keysecondary: ['king', 'queen'],
      selective: true, use_regex: false, extensions: { _risu_source_hash: 'stamp' } };
    const ctx = {
      chatId: 'chat-1', entries: [entry, { ...entry, id: 'regex', use_regex: true, scan_depth: 2,
        key: ['/rain/i'], keysecondary: [], extensions: { _risu_source_hash: 'stamp' } }],
      messages: ['Hi', 'dragon', 'a', 'b', 'c'].map((content, i) => ({ content, role: 'user', is_greeting: i === 0 })),
      chatTurn: 4, chatMetadata: {},
      activationSettings: { globalScanDepth: 5, maxRecursionPasses: 0 },
    };
    const result = await captured.worldInfoInterceptor!({ ...ctx, ownsPreset: true });
    expect(result).toMatchObject({ mutated: [
      { id: 'imported', scan: { messageStart: -1, excludeGreeting: true, literalMode: 'risu',
        secondaryGroups: [['king', 'queen'], ['castle', 'forest'], ['moon']] } },
      { id: 'regex', scan: { messageStart: 2, excludeGreeting: true, regexLiterals: true } },
    ] });
    expect(await captured.worldInfoInterceptor!({ ...ctx, ownsPreset: false })).toEqual({ disabled: ['imported', 'regex'], mutated: [
      { id: 'imported', outputOrder: 'insertion' }, { id: 'regex', outputOrder: 'insertion' },
    ] });
  });

  test('loadLoreBookV3Prompt restores archived punctuation only when the split keys are intact', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const lore = loreBookSchema.parse({ key: '/[.!?;]$/', secondkey: '/one;two/', selective: true, useRegex: true,
      content: '@@position pt_secret\nFound' });
    const old = { ...mapLoreBookEntry(lore, 'book', new Map(), 0, () => 'old'),
      key: ['/[.!?', ']$/'], keysecondary: ['/one', 'two/'], book_source: 'character' };
    old.extensions['_risu_source_hash'] = computeEntrySourceHash(old);
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { module: { lorebook: [lore] } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries: [old, { ...old, id: 'edited', keysecondary: ['/new/'] }], ownsPreset: true, messages: [],
      chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: object }[] };
    const scans = Object.fromEntries(result.mutated.map(m => [m.id, m.scan]));
    expect(scans.old).toMatchObject({ primaryKeys: [lore.key], secondaryGroups: [[lore.secondkey]], regexLiterals: true });
    expect(scans.edited).toMatchObject({ secondaryGroups: [['/new/']] });
    expect(scans.edited).not.toHaveProperty('primaryKeys');
    expect(old.key).toEqual(['/[.!?', ']$/']);
  });

  test('loadLoreBookV3Prompt clears an archived additional key mistaken for a primary key', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const content = '@@position pt_secret\nFound';
    const lore = loreBookSchema.parse({ key: '', content: '@@additional_keys castle\n' + content });
    const old = { ...mapLoreBookEntry({ ...lore, key: 'castle', content }, 'book', new Map(), 0, () => 'old'),
      book_source: 'character', exclude_greeting: false };
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { module: { lorebook: [lore] } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries: [old, { ...old, id: 'edited', key: ['tower'] }], ownsPreset: true, messages: [],
      chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: object }[] };
    const scans = Object.fromEntries(result.mutated.map(m => [m.id, m.scan]));
    expect(scans.old).toMatchObject({ primaryKeys: [], secondaryGroups: [['castle']] });
    expect(scans.edited).not.toHaveProperty('primaryKeys');
    expect(old.key).toEqual(['castle']);
  });

  test('loadLoreBookV3Prompt recovers flattened groups only for intact archived module rows', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const lore = loreBookSchema.parse({
      key: 'dragon', secondkey: 'queen,king', selective: true, insertorder: 10, comment: 'Gate',
      content: '@@additional_keys castle,forest\n@@additional_keys moon\n@@position pt_secret\nBody',
      mode: 'normal', alwaysActive: false,
    });
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { module: { lorebook: [lore] } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const entry = {
      ...mapLoreBookEntry(lore, 'book-1', new Map(), 0, () => 'old'),
      key: ['dragon', 'castle', 'forest', 'moon'], book_source: 'character',
      content: '@@position pt_secret\nBody', selective_logic: 0,
      extensions: { _risu_array_index: 0, risu_mode: 'normal' } as Record<string, unknown>,
    };
    entry.extensions['_risu_source_hash'] = computeEntrySourceHash(entry);
    const persisted = { ...entry, id: 'persisted', exclude_greeting: false };
    const ctx = { chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      messages: [], chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
      entries: [entry, persisted, { ...entry, id: 'edited', content: 'Updated' },
        { ...persisted, id: 'new-key', key: ['dragon'] }, { ...persisted, id: 'new-body', content: 'Edited' },
        { ...entry, id: 'moved', book_source: 'chat' }],
    };
    const run = async (ownsPreset: boolean) => {
      const result = await captured.worldInfoInterceptor!({ ...ctx, ownsPreset }) as { mutated: { id: string; scan: unknown }[] };
      return Object.fromEntries(result.mutated.map(({ id, scan }) => [id, scan]));
    };
    const scans = await run(true);
    expect(scans.old).toMatchObject({ primaryKeys: ['dragon'],
      secondaryGroups: [['queen', 'king'], ['castle', 'forest'], ['moon']] });
    expect(scans.persisted).toMatchObject({ primaryKeys: ['dragon'],
      secondaryGroups: [['queen', 'king'], ['castle', 'forest'], ['moon']] });
    expect(scans['new-key']).not.toHaveProperty('primaryKeys');
    expect(scans['new-body']).not.toHaveProperty('primaryKeys');
    expect(persisted.exclude_greeting).toBe(false);
    expect(scans.edited).not.toHaveProperty('primaryKeys');
    expect(scans.moved).not.toHaveProperty('primaryKeys');
    expect((await run(false)).old).toBeUndefined();
    expect(entry.key).toEqual(['dragon', 'castle', 'forest', 'moon']);
  });

  test.each([
    ['@@probability 0', 'dragon'],
    ['@@activate_only_after 8', 'dragon'],
    ['@@probability 0', ''],
  ] as const)('loadLoreBookV3Prompt recovers activation for archived %s with key "%s"', async (gate, key) => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const lore = loreBookSchema.parse({
      key, secondkey: '', selective: false, insertorder: 10, comment: 'Gate',
      content: '@@activate\n' + gate + '\n@@position pt_secret\nBody', mode: 'normal', alwaysActive: false,
    });
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { module: { lorebook: [lore] } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const old = { ...mapLoreBookEntry(lore, 'book-1', new Map(), 0, () => 'old'), book_source: 'character' };
    delete old.extensions['_risu_force_activate'];
    old.extensions['_risu_source_hash'] = computeEntrySourceHash(old);
    expect(await captured.worldInfoInterceptor!({
      chatId: 'chat-1', userId: 'user-1', characterId: 'char-1', ownsPreset: true, messages: [], chatTurn: 0,
      chatMetadata: {}, activationSettings: { globalScanDepth: 5 }, entries: [
        old, { ...old, id: 'persisted', exclude_greeting: false }, { ...old, id: 'edited', content: gate + '\nEdited' },
      ],
    })).toMatchObject({ disabled: key ? ['edited'] : ['old', 'persisted', 'edited'] });
  });

  test('convertCharbook applies complete card settings before per-entry scans and exclusions', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const entry = worldInfoEntry('rule', { content: '@@exclude_keys castle\n@@position pt_secret\nBody',
      key: ['dragon'], extensions: { _risu_source_hash: 'stamp' } });
    const run = async (character_book: object) => {
      const active = makeStubActiveCard();
      Object.assign(active.lumirealm, { source: { card: { data: { character_book } } } });
      deps.activeCardByChat.set('chat-1', active);
      return captured.worldInfoInterceptor!({
        chatId: 'chat-1', userId: 'user-1', characterId: 'char-1', ownsPreset: true,
        entries: [entry, { ...entry, id: 'wide', scan_depth: 2 }],
        messages: [worldInfoMessage('0', 'welcome', { is_greeting: true }), worldInfoMessage('1', 'castle'),
          worldInfoMessage('2', 'dragon')], chatTurn: 2, chatMetadata: {}, activationSettings: { globalScanDepth: 2 },
      }) as Promise<{ disabled?: string[]; mutated: { id: string; scan: unknown }[] }>;
    };
    const settings = { scan_depth: 1, token_budget: 800, recursive_scanning: true };
    const result = await run(settings);
    expect(result.disabled).toBeUndefined();
    expect(result.mutated.find(e => e.id === 'wide')?.scan)
      .toMatchObject({ excludedGroups: [{ keys: ['castle'] }] });
    expect(result.mutated.find(e => e.id === 'rule')?.scan).toMatchObject({ messageStart: 1 });
    expect(result.mutated.find(e => e.id === 'wide')?.scan).toMatchObject({ messageStart: 0 });
    expect((await run({ scan_depth: 1 })).mutated.find(e => e.id === 'rule')?.scan)
      .toMatchObject({ messageStart: 0 });
    expect((await run({ ...settings, scan_depth: 0 })).mutated.find(e => e.id === 'rule')?.scan)
      .toMatchObject({ messageStart: 2 });
    expect((await run({ ...settings, scan_depth: 3 })).mutated.find(e => e.id === 'rule')?.scan)
      .toMatchObject({ messageStart: -1 });
  });

  test('loadLoreBookV3Prompt delegates negative keys to the same scan as positive keys, except for constants', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const base = worldInfoEntry('rule', { content: '@@exclude_keys moon,sun\n@@exclude_keys_all rain,fog\nBody',
      key: ['dragon'], extensions: { _risu_source_hash: 'stamp' } });
    const ctx = { chatId: 'chat-1', userId: 'user-1', characterId: 'char-1', messages: [worldInfoMessage('0', 'dragon moon')],
      chatTurn: 1, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
      entries: [base, { ...base, id: 'constant', constant: true },
        { ...base, id: 'regex', use_regex: true, key: ['/dragon/i'], content: '@@exclude_keys /moon/i\nBody' },
        { ...base, id: 'unstamped', extensions: {} }],
    };
    const result = await captured.worldInfoInterceptor!({ ...ctx, ownsPreset: true }) as {
      disabled: string[]; mutated: { id: string; scan: unknown }[];
    };
    expect(result.disabled).toEqual(['unstamped']);
    const scans = Object.fromEntries(result.mutated.map(m => [m.id, m.scan]));
    expect(scans.rule).toMatchObject({ excludedGroups: [{ keys: ['moon', 'sun'] }, { keys: ['rain', 'fog'], all: true }] });
    expect(scans.constant).toEqual({ sourceOrder: 1 });
    expect(scans.regex).toMatchObject({ regexLiterals: true, excludedGroups: [{ keys: ['/moon/i'] }] });
    expect(await captured.worldInfoInterceptor!(ctx)).toMatchObject({ disabled: ['rule', 'regex', 'unstamped'] });
  });

  test('convertCharbook preserves an explicit zero token budget only for a complete, owned book', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const active = makeStubActiveCard();
    const book: Record<string, unknown> = { scan_depth: 1, token_budget: 0, recursive_scanning: true };
    Object.assign(active.lumirealm, { source: { card: { data: { character_book: book } } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const run = (ownsPreset: boolean) => captured.worldInfoInterceptor!({
      chatId: 'chat-1', userId: 'user-1', characterId: 'char-1', entries: [], ownsPreset, messages: [],
      chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    });
    expect(await run(true)).toMatchObject({ activationOverrides: { sourceTokenBudget: 0 } });
    expect(await run(false)).toBeUndefined();
    delete book.scan_depth;
    expect(await run(true)).toBeUndefined();
  });

  test('convertCharbook retains card and text probabilities across import, edits and archive recovery', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const card = { entries: [{ keys: ['dragon'], content: '@@position pt_secret\n@@probability 100\nFound',
      name: 'Event', extensions: { useProbability: true, probability: 20 } }] };
    const lore = loreBookSchema.parse(convertCharacterBook(card)[0]);
    const row = { ...mapLoreBookEntry(lore, 'book', new Map(), 0, () => 'card'), book_source: 'character' };
    const saved = { ...row, id: 'saved', extensions: { ...row.extensions } };
    delete saved.extensions['_risu_prior_probabilities'];
    saved.extensions['_risu_source_hash'] = computeEntrySourceHash(saved);
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { card: { data: { character_book: card } } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const entries = [row, saved, { ...saved, id: 'edited', content: 'Changed' },
      { ...row, id: 'disabled', use_probability: false }, { ...row, id: 'adjusted', probability: 40 }];
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries, ownsPreset: true, messages: [], chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: { probabilities?: number[] } }[] };
    expect(Object.fromEntries(result.mutated.map(m => [m.id, m.scan.probabilities]))).toEqual({
      card: [20, 100], saved: [20, 100], edited: undefined, disabled: undefined, adjusted: [20, 40],
    });
    expect(saved.extensions).not.toHaveProperty('_risu_prior_probabilities');
  });

  test.each([
    { options: { useProbability: true, probability: 0 }, required: true, chance: 0 },
    { options: { risu_activationPercent: 20 }, required: false, chance: 20 },
    { options: { risu_activationPercent: 20 }, required: true, chance: 20 },
  ])('recovers a direct card with omitted options and intact archived keys %j', async ({ options, required, chance }) => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const body = '@@position pt_secret\nFIRST';
    const content = required ? '@@position pt_secret\n@@additional_keys castle\nFIRST' : body;
    const source = { entries: [{ keys: ['dragon'], constant: false, case_sensitive: false, content,
      insertion_order: 10, name: 'Entry0', extensions: options }] };
    const old = loreBookSchema.parse({ key: required ? 'dragon,castle' : 'dragon', content: body,
      insertorder: 10, comment: 'Entry0', extentions: { risu_case_sensitive: false } });
    const saved = { ...mapLoreBookEntry(old, 'book', new Map(), 0, () => 'old'),
      exclude_greeting: false, book_source: 'character' };
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { card: { data: { character_book: source } } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries: [saved, { ...saved, id: 'edited', content: 'Changed' }, { ...saved, id: 'renamed', comment: 'Edited' }],
      ownsPreset: true, messages: [], chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: object }[] };
    const scans = Object.fromEntries(result.mutated.map(m => [m.id, m.scan]));
    expect(scans.old).toMatchObject({ primaryKeys: ['dragon'], probabilities: [chance] });
    if (required) expect(scans.old).toMatchObject({ secondaryGroups: [['castle']] });
    for (const edited of [scans.edited, scans.renamed]) {
      expect(edited).not.toHaveProperty('probabilities');
      expect(edited).not.toHaveProperty('primaryKeys');
    }
    expect(saved.use_probability).toBe(false);
  });

  test.each([
    { key: '/drag[o]n/i', use_regex: true, extensions: {}, scan: { regexLiterals: true } },
    { key: 'dragon', use_regex: false, extensions: { match_whole_words: true }, scan: { matchWholeWords: true } },
    { key: 'dragon', use_regex: false, extensions: { selectiveLogic: 2 },
      scan: { secondaryGroups: [], excludedGroups: [{ keys: ['castle'] }] } },
    { key: 'dragon', use_regex: false, extensions: { delay: 3 }, scan: {} },
    { key: ';', use_regex: false, extensions: {}, scan: { literalMode: 'risu' } },
  ])('convertCharbook restores a direct import scan only for unchanged rows %j', async ({ key, use_regex, extensions, scan }) => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const content = '@@position pt_secret\nFound';
    const secondary = 'selectiveLogic' in extensions ? ['castle'] : [];
    const selective = secondary.length > 0;
    const source = { entries: [{ keys: [key], content, use_regex, extensions, secondary_keys: secondary, selective }] };
    const old = loreBookSchema.parse({ key: key.replaceAll(';', ','), content, insertorder: 0, selective,
      secondkey: secondary.join(',') });
    const saved = { ...mapLoreBookEntry(old, 'book', new Map(), 0, () => 'old'),
      exclude_greeting: false, book_source: 'character' };
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { card: { data: { character_book: source } } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries: [saved, { ...saved, id: 'edited', content: 'Edited' }], ownsPreset: true, messages: [],
      chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: object }[]; disabled?: string[] };
    const scans = Object.fromEntries(result.mutated.map(m => [m.id, m.scan]));
    expect(scans.old).toMatchObject({ primaryKeys: [key], ...scan });
    expect(result.disabled ?? []).toEqual('delay' in extensions ? ['old'] : []);
    if (saved.key.length) expect(scans.edited).toMatchObject({ literalMode: 'risu', matchWholeWords: false });
    expect(scans.edited).not.toHaveProperty('primaryKeys');
    expect(scans.edited).not.toHaveProperty('excludedGroups');
    expect(saved).toMatchObject({ content, use_regex: false, match_whole_words: false, selective });
  });

  test('recovers the original card percentage on an unedited older direct import', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const content = '@@position pt_secret\n@@probability 100\nFound';
    const source = { entries: [{ keys: [], constant: true, case_sensitive: false, content,
      extensions: { useProbability: true, probability: 20 } }] };
    const lore = loreBookSchema.parse({ mode: 'constant', alwaysActive: true, content, insertorder: 0,
      extentions: { risu_case_sensitive: false } });
    const row = { ...mapLoreBookEntry(lore, 'book', new Map(), 0, () => 'old'), book_source: 'character' };
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { card: { data: { character_book: source } } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries: [row, { ...row, id: 'edited', probability: 40 }], ownsPreset: true, messages: [],
      chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: { probabilities?: number[] } }[] };
    expect(Object.fromEntries(result.mutated.map(m => [m.id, m.scan.probabilities]))).toEqual({
      old: [20, 100], edited: undefined,
    });
  });

  test.each(['ordinary lore', 'slot', '@@additional_keys castle', '@@activate', '@@dont_activate', '@@unrecursive',
    '@@no_recursive_search', '@@priority 30'])(
    'loadLoreBookV3Prompt restores a skipped scan limit until an edit (%s)', async (extra) => {
      setupSpindle(stub, captured, true);
      const { deps } = makeMockDeps();
      const position = extra === 'ordinary lore' ? '' : '@@position pt_secret\n';
      const content = '\n' + position + '@@scan_depth 1\n' + (extra.startsWith('@@') ? extra + '\n' : '') + 'Found';
      const lore = loreBookSchema.parse({ key: 'dragon', content });
      const row = { ...mapLoreBookEntry({ ...lore, content: '' }, 'book', new Map(), 0, () => 'old'),
        content, book_source: 'character' };
      row.extensions['_risu_source_hash'] = computeEntrySourceHash(row);
      const active = makeStubActiveCard();
      Object.assign(active.lumirealm, { source: { module: { lorebook: [lore] } } });
      deps.activeCardByChat.set('chat-1', active);
      createLumiInterceptors(deps).registerAll();
      const result = await captured.worldInfoInterceptor!({
        chatId: 'chat-1', userId: 'user-1', characterId: 'char-1', ownsPreset: true,
        entries: [row, { ...row, id: 'wide', scan_depth: 2 }, { ...row, id: 'edited', content: 'Changed' }],
        messages: [worldInfoMessage('1', 'dragon castle'), worldInfoMessage('2', 'quiet')],
        chatTurn: 2, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
      }) as { mutated: { id: string; scan: object; content?: string }[]; disabled?: string[]; forced?: string[] };
      if (!position) expect(result.mutated.find(m => m.id === 'old')?.content).toBe('Found');
      const scans = Object.fromEntries(result.mutated.map(m => [m.id, m.scan]));
      expect(scans.old).toMatchObject({ messageStart: 1 });
      if (extra.includes('additional_keys')) expect(scans.old).toMatchObject({ secondaryGroups: [['castle']] });
      if (extra.includes('unrecursive')) expect(scans.old).toMatchObject({ preventRecursion: true });
      if (extra.includes('no_recursive_search')) expect(scans.old).toMatchObject({ excludeRecursion: true });
      if (extra.includes('priority')) expect(scans.old).toMatchObject({ priority: 30 });
      for (const edit of [scans.wide, scans.edited]) {
        expect(edit).not.toHaveProperty('excludeRecursion');
        expect(edit).not.toHaveProperty('priority');
      }
      expect(result.forced?.includes('old') ?? false).toBe(extra.startsWith('@@activate'));
      expect(result.disabled?.includes('old') ?? false).toBe(extra.startsWith('@@dont_activate'));
      expect(scans.wide).toMatchObject({ messageStart: 0 });
      expect(scans.edited).toMatchObject({ messageStart: -3 });
      expect(scans.edited).not.toHaveProperty('secondaryGroups');
      expect(row.scan_depth).toBeNull();
    },
  );

  test('archived entries that once skipped commands after leading whitespace recover only before edits', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const content = '\n@@position pt_secret\n@@additional_keys moon\n@@probability 20\nFound';
    const lore = loreBookSchema.parse({ key: 'dragon', content });
    const row = { ...mapLoreBookEntry({ ...lore, content: '' }, 'book', new Map(), 0, () => 'old'),
      content, book_source: 'character' };
    row.extensions['_risu_source_hash'] = computeEntrySourceHash(row);
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { module: { lorebook: [lore] } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries: [row, { ...row, id: 'edited', content: 'Changed' }], ownsPreset: true, messages: [],
      chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: object }[] };
    const scans = Object.fromEntries(result.mutated.map(m => [m.id, m.scan]));
    expect(scans.old).toMatchObject({ secondaryGroups: [['moon']], probabilities: [20] });
    expect(scans.edited).not.toHaveProperty('probabilities');
    expect(scans.edited).not.toHaveProperty('secondaryGroups');
    expect(row.use_probability).toBe(false);
  });

  test('loadLoreBookV3Prompt lets individual entries opt in when the card disables propagation', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const source = (content: string) => loreBookSchema.parse({ key: 'dragon', secondkey: '', selective: false, insertorder: 10,
      comment: 'Gate', content, mode: 'normal', alwaysActive: false });
    const map = (text: string, id: string) => ({ ...mapLoreBookEntry(source(text), 'book', new Map(), 0, () => id),
      book_source: 'character' });
    const text = '@@recursive\nBody';
    const explicit = map(text, 'explicit');
    const saved = { ...explicit, id: 'saved', extensions: { ...explicit.extensions } };
    delete saved.extensions['_risu_recursive'];
    saved.extensions['_risu_source_hash'] = computeEntrySourceHash(saved);
    const normal = map('Body', 'default');
    normal.extensions['_risu_array_index'] = 1;
    const entries = [normal, explicit, saved, { ...saved, id: 'edited', content: 'Changed' },
      map('@@recursive\n@@unrecursive\nBody', 'off'), map('@@unrecursive\n@@recursive\nBody', 'on')];
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { module: { lorebook: [source(text)] },
      card: { data: { character_book: { scan_depth: 4, recursive_scanning: false, token_budget: 800 } } } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const run = (ownsPreset: boolean) => captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1',
      characterId: 'char-1', entries, ownsPreset, messages: [], chatTurn: 0, chatMetadata: {},
      activationSettings: { globalScanDepth: 5, maxRecursionPasses: 3 },
    }) as Promise<{ activationOverrides?: object; mutated: { id: string; scan: { preventRecursion?: true } }[] }>;
    const result = await run(true);
    expect(result.activationOverrides).toEqual({ sourceTokenBudget: 800 });
    expect(Object.fromEntries(result.mutated.map(m => [m.id, !!m.scan.preventRecursion]))).toEqual({
      default: true, explicit: false, saved: false, edited: true, off: true, on: false,
    });
    expect(saved.extensions).not.toHaveProperty('_risu_recursive');
    expect((await run(false)).activationOverrides).toEqual({ disableRecursion: true });
  });

  test('convertCharbook applies the card word boundary only to entries without overrides, including archived partials', async () => {
    setupSpindle(stub, captured, true);
    const { deps } = makeMockDeps();
    const source = (content: string) => loreBookSchema.parse({ key: 'dragon', secondkey: '', selective: false, insertorder: 10,
      comment: 'Gate', content, mode: 'normal', alwaysActive: false });
    const map = (text: string, id: string) => ({ ...mapLoreBookEntry(source(text), 'book', new Map(), 0, () => id),
      book_source: 'character' });
    const partial = map('@@match_partial_word\nBody', 'partial');
    const saved = { ...partial, id: 'saved', extensions: { ...partial.extensions } };
    delete saved.extensions['_risu_match_partial_word'];
    saved.extensions['_risu_source_hash'] = computeEntrySourceHash(saved);
    const normal = map('Body', 'default');
    normal.extensions['_risu_array_index'] = 1;
    const entries = [normal, partial, saved, map('@@match_full_word\nBody', 'full')];
    const active = makeStubActiveCard();
    Object.assign(active.lumirealm, { source: { module: { lorebook: [source('@@match_partial_word\nBody')] },
      card: { data: { character_book: { scan_depth: 1, recursive_scanning: true, token_budget: 800,
        extensions: { risu_fullWordMatching: true } } } } } });
    deps.activeCardByChat.set('chat-1', active);
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({ chatId: 'chat-1', userId: 'user-1', characterId: 'char-1',
      entries, ownsPreset: true, messages: [], chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    }) as { mutated: { id: string; scan: { matchWholeWords?: boolean } }[] };
    const words = Object.fromEntries(result.mutated.map(m => [m.id, m.scan.matchWholeWords]));
    expect(words).toMatchObject({ default: true, partial: false, saved: false, full: true });
    expect(partial.match_whole_words).toBe(false);
    expect(saved.extensions).not.toHaveProperty('_risu_match_partial_word');
  });

  test('owned selection receives the current toggles and template variable defaults for stamped lore', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    const calls: unknown[] = [];
    createLumiInterceptors({ ...deps, resolveReadonlyMany: async (templates, _chat, _char, _user, options) => {
      calls.push(options);
      return templates;
    } }).registerAll();
    await captured.worldInfoInterceptor!({
      chatId: 'chat-1', userId: 'user-1', characterId: 'char-1', ownsPreset: true, purpose: 'query',
      ownedPreset: { id: 'preset', userName: 'Kai', personaText: 'Visitor', charName: 'Aria', model: 'chosen',
        metadata: { defaultVariables: 'mood=calm', promptSettings: { jailbreakToggle: true },
          blockMeta: { note: { type: 'authornote', itemIndex: 0, defaultText: 'Default', baselineSha256: '' } } },
        promptVariables: { toggle_show: 1, toggle_default: 0 }, promptVariableDefaults: { toggle_show: 0, toggle_default: 0 } },
      entries: [worldInfoEntry('rule', { content: '{{getvar::mood}} {{previous_chat_log::0}}', extensions: { _risu_source_hash: 'stamp' } })],
      messages: [
        { role: 'assistant', is_user: false, is_greeting: false, content: 'X' },
        { role: 'user', is_user: true, is_greeting: false, content: 'dragon' },
      ], chatTurn: 2, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    });
    expect(calls).toEqual([{ cbsContext: true, ownedPreset: {
      jailbreakToggle: true, toggles: { toggle_show: '1', toggle_default: '0' }, overrides: { toggle_show: '1' }, defaults: { mood: 'calm' },
      userName: 'Kai', personaText: 'Visitor', charName: 'Aria', model: 'chosen', authorsNote: 'Default',
      frame: { variables: {}, messages: [
        { role: 'assistant', content: 'X', createdAt: 0 },
        { role: 'user', content: 'dragon', createdAt: 0 },
      ] },
    } }]);
  });

  test('owned standalone depth entries retain their Risu direction and role', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const base = { content: 'Lore', constant: true, key: [], position: 4, role: 'assistant',
      extensions: { _risu_source_hash: 'stamp' } };
    const out = await captured.worldInfoInterceptor!({
      chatId: 'chat-1', ownsPreset: true, entries: [
        { ...base, id: 'one', depth: 1 },
        { ...base, id: 'end', depth: 0 },
        { ...base, id: 'two', depth: 0, extensions: { ...base.extensions, _risu_reverse_depth_note: 'previous import' } },
      ], messages: [], chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
    });
    expect(out).toMatchObject({ mutated: [
      { id: 'one', placement: { type: 'chat_depth', depth: 1, direction: 'from_start', role: 'assistant' } },
      { id: 'end', placement: { type: 'preset_block', marker: 'postEverything', side: 'before', last: true } },
      { id: 'two', placement: { type: 'chat_depth', depth: 0, direction: 'from_end', role: 'assistant' } },
    ] });
  });

  test('worldInfoInterceptor: handles missing userId cleanly', async () => {
    setupSpindle(stub, captured);
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const result = await captured.worldInfoInterceptor!({
      assemblyId: 'assembly-1',
      chatId: 'chat-1',
      entries: [],
      messages: [],
      chatTurn: 0,
      chatMetadata: {},
    });
    expect(result).toBeUndefined();
  });

  test('owned sticky effects wait for the host, use this chat only and ignore read-only signals', async () => {
    setupSpindle(stub, captured, true);
    stub.chatsGetReturn = () => ({ metadata: { chat_variables: { mood: 'ok' } } });
    const { deps } = makeMockDeps();
    createLumiInterceptors(deps).registerAll();
    const input = {
      chatId: 'chat-1', characterId: 'char-1', userId: 'user-1', ownsPreset: true,
      entries: [worldInfoEntry('one', { key: ['dragon'], content: '@@position pt_slot\n@@keep_activate_after_match\nBody',
        extensions: { _risu_source_hash: 'stamp' } })],
      messages: [], chatTurn: 0, chatMetadata: {}, activationSettings: { globalScanDepth: 5 },
      purpose: 'prompt', dryRun: false,
    };
    expect(await captured.worldInfoInterceptor!({ ...input, dryRun: true })).not.toHaveProperty('notifyOnMatch');
    expect(await captured.worldInfoInterceptor!(input)).toMatchObject({ notifyOnMatch: [{ id: 'one', tag: '__internal_ka_one' }] });
    const matched = { ...input, entries: [], matchedTags: ['__internal_ka_one'] };
    await captured.worldInfoInterceptor!({ ...matched, dryRun: true });
    await captured.worldInfoInterceptor!({ ...matched, purpose: 'query' });
    expect(stub.chatsUpdateCalls).toEqual([]);
    await captured.worldInfoInterceptor!(matched);
    expect(stub.chatsUpdateCalls).toEqual([{
      chatId: 'chat-1', metadata: { chat_variables: { mood: 'ok', __internal_ka_one: 'true' } }, userId: 'user-1',
    }]);
  });

  test('worldInfoInterceptor: persists sticky keep-activate writes via one chats.update', async () => {
    setupSpindle(stub, captured);
    stub.chatsGetReturn = () => ({ metadata: {} });
    const { deps } = makeMockDeps();
    deps.activeCardByChat.set('chat-1', makeStubActiveCard());
    createLumiInterceptors(deps).registerAll();

    const input = {
      chatId: 'chat-1',
      characterId: 'char-1',
      userId: 'user-1',
      entries: [
        worldInfoEntry('dragon-lore', {
          key: ['dragon'],
          content: 'sticky body',
          extensions: {
            _risu_array_index: 0,
            _risu_decorators: [{ name: 'keep_activate_after_match', args: [] }],
          },
        }),
      ],
      messages: [worldInfoMessage('message-1', 'a dragon flew overhead')],
      chatTurn: 1,
      chatMetadata: {},
      activationSettings: { globalScanDepth: 5 },
      generationType: 'normal',
      dryRun: false,
    };
    await captured.worldInfoInterceptor!({ ...input, purpose: 'query' });
    await captured.worldInfoInterceptor!({ ...input, dryRun: true, purpose: 'prompt' });
    expect(stub.chatsUpdateCalls).toEqual([]);
    const result = await captured.worldInfoInterceptor!(input);
    expect(result).toBeUndefined();
    expect(stub.chatsUpdateCalls).toEqual([{
      chatId: 'chat-1',
      metadata: { chat_variables: { '__internal_ka_dragon-lore': '1' } },
      userId: 'user-1',
    }]);
  });
});
