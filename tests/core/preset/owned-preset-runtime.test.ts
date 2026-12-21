import { afterEach, describe, expect, test } from 'bun:test';
import { setDecoratorBuffers, clearDecoratorBuffers } from '../../../src/interpreter/decorator-buffers.js';
import { translateRisuPreset } from '../../../src/core/preset/risup-translator.js';
import {
  OWNED_PRESET_CAPABILITY,
  type LumirealmPresetMetadata,
  hasOwnedPresetCapability,
  isLegacyRisuPreset,
  isOwnedVerbatimPreset,
  readLumirealmPresetMeta,
} from '../../../src/core/preset/owned-metadata.js';
import {
  evaluateOwnedPresetBlock,
  extractPositionPtFromActivatedEntries,
  mergeActivatedLore,
  replaceSlotOnce,
} from '../../../src/core/preset/runtime-evaluator.js';
import { createLumiInterceptors, type CreateLumiInterceptorsDeps } from '../../../src/interceptors/lumi-hooks.js';
import {
  cacheMacroInterceptor,
  lookupMacroInterceptor,
  resetMacroInterceptorCache,
} from '../../../src/state/macro-interceptor-cache.js';
import { resetPresetToggleValues } from '../../../src/state/preset-toggle-values.js';
import { selectPresetScopedRegexRows } from '../../../src/state/preset-regex-activation.js';
import { setupRealmBackend } from '../../../src/realm/backend.js';
import {
  listPresetSourceIds,
  pruneOrphanPresetSources,
  readPresetSource,
  type PresetSourceStorageLike,
} from '../../../src/state/preset-source-store.js';

const ALLOWED_BLOCK_KEYS = new Set([
  'id', 'name', 'content', 'role', 'enabled', 'position', 'depth',
  'marker', 'isLocked', 'color', 'injectionTrigger', 'characterTagTrigger',
  'group', 'categoryMode', 'variables',
]);

function makeMemoryStorage(): PresetSourceStorageLike & { readonly data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  const key = (path: string, userId?: string) => `${userId ?? ''}:${path}`;
  return {
    data,
    async delete(path: string, userId?: string) {
      data.delete(key(path, userId));
    },
    async list(prefix: string, userId?: string) {
      const fullPrefix = key(prefix, userId);
      const out: string[] = [];
      for (const k of data.keys()) {
        if (k.startsWith(fullPrefix)) out.push(k.slice(`${userId ?? ''}:`.length));
      }
      return out;
    },
    async getJson<T = unknown>(path: string, opts?: { fallback?: T; userId?: string }) {
      const k = key(path, opts?.userId);
      if (!data.has(k)) return opts?.fallback as T;
      return structuredClone(data.get(k)) as T;
    },
    async setJson(path: string, value: unknown, opts?: { userId?: string }) {
      data.set(key(path, opts?.userId), structuredClone(value));
    },
  };
}

const savedSpindle = (globalThis as { spindle?: unknown }).spindle;
afterEach(() => {
  (globalThis as { spindle?: unknown }).spindle = savedSpindle;
  resetMacroInterceptorCache();
  resetPresetToggleValues();
});

describe('Capability-gated verbatim preset import and storage split', () => {
  test('detects owned-preset-evaluation-v1 host capability safely', () => {
    expect(hasOwnedPresetCapability(undefined)).toBe(false);
    expect(hasOwnedPresetCapability({})).toBe(false);
    expect(hasOwnedPresetCapability({ capabilities: {} })).toBe(false);
    expect(hasOwnedPresetCapability({ capabilities: { [OWNED_PRESET_CAPABILITY]: 0 } })).toBe(false);
    expect(hasOwnedPresetCapability({ capabilities: { [OWNED_PRESET_CAPABILITY]: 1 } })).toBe(false);
    expect(hasOwnedPresetCapability({ capabilities: { [OWNED_PRESET_CAPABILITY]: true } })).toBe(false);
    expect(hasOwnedPresetCapability({ capabilities: { [OWNED_PRESET_CAPABILITY]: 2 } })).toBe(true);
    expect(hasOwnedPresetCapability({ capabilities: { [OWNED_PRESET_CAPABILITY]: 3 } })).toBe(true);
  });

  test('sendChat ignores stale plain text on slot blocks and preserves whitespace-only formats', () => {
    for (const type of ['description', 'persona', 'authornote', 'memory']) {
      for (const innerFormat of [undefined, '', '  ']) {
        const raw = { promptTemplate: [{ type, text: 'Old', ...(innerFormat === undefined ? {} : { innerFormat }) }, { type: 'chat' }] };
        const owned = translateRisuPreset(raw, 'changed.risup', { owned: true });
        const legacy = translateRisuPreset(raw, 'changed.risup', { owned: false });
        expect(legacy.preset.prompt_order![0]!.content).toBe('Old');
        const content = owned.preset.prompt_order![0]!.content;
        expect(content).toBe(innerFormat ?? '');
        expect(evaluateOwnedPresetBlock({
          template: content, blockMeta: { itemIndex: 0, type, baselineSha256: '' },
          presetMeta: {}, chatId: 'chat', userName: 'User', charName: 'Char', personaText: 'Live',
          authorsNote: 'Live', memoryContent: 'Live',
          character: { description: 'Live', personality: '', scenario: '' }, chat: { messages: [] },
          variables: {}, positionPt: {},
        }).trim()).toBe(innerFormat ? '' : 'Live');
      }
    }
  });

  test('capable host stores verbatim Risu CBS, keeps structural markers, omits cache, and appends postEverything', () => {
    const raw = {
      name: 'Verbatim Preset',
      customPromptTemplateToggle: 'style=Style=select=Calm,Tense',
      templateDefaultVariables: 'mood=steady',
      promptSettings: {
        postEndInnerFormat: 'Final raw end line',
        sendChatAsSystem: false,
      },
      promptTemplate: [
        { type: 'plain', type2: 'main', role: 'system', name: 'Main', text: '{{#if_pure {{? {{getglobalvar::toggle_style}}=1}}}}Tense{{/if_pure}}' },
        { type: 'description', role2: 'user', name: 'Desc', innerFormat: '<Card>\n{{slot}}\n</Card>' },
        { type: 'persona', role2: 'user', name: 'Persona', innerFormat: '<User>{{slot}}</User>' },
        { type: 'authornote', role2: 'system', name: 'AN', innerFormat: '<AN>{{slot}}</AN>', defaultText: 'Default note' },
        { type: 'memory', role2: 'system', name: 'Mem', innerFormat: '<Mem>{{slot}}</Mem>' },
        { type: 'cache', name: 'Cache Breakpoint', role: 'all', depth: 2 },
        { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
      ],
    };

    const { preset } = translateRisuPreset(raw, 'fallback.risup', { owned: true, sourceCaptured: true });
    expect(isOwnedVerbatimPreset(preset.metadata)).toBe(true);
    expect(isLegacyRisuPreset(preset.metadata)).toBe(false);

    const blocks = preset.prompt_order ?? [];
    for (const block of blocks) {
      for (const k of Object.keys(block)) {
        expect(ALLOWED_BLOCK_KEYS.has(k)).toBe(true);
      }
    }

    const main = blocks.find((b) => b.name === 'Main')!;
    expect(main.content).toBe('{{#if_pure {{? {{getglobalvar::toggle_style}}=1}}}}Tense{{/if_pure}}');
    expect(main.content).not.toContain('risuCalc');
    expect(main.content).not.toContain('risuGlobalVar');

    const desc = blocks.find((b) => b.name === 'Desc')!;
    expect(desc.marker).toBe('char_description');
    expect(desc.role).toBe('user');
    expect(desc.content).toBe('<Card>\n{{slot}}\n</Card>');

    const persona = blocks.find((b) => b.name === 'Persona')!;
    expect(persona.marker).toBe('persona_description');
    expect(persona.role).toBe('user');
    expect(persona.content).toBe('<User>{{slot}}</User>');

    const mem = blocks.find((b) => b.name === 'Mem')!;
    expect(mem.content).toBe('<Mem>{{slot}}</Mem>');

    expect(blocks.find((b) => b.name === 'Cache Breakpoint')).toBeUndefined();

    const post = blocks.find((b) => b.name === 'Post Everything')!;
    expect(post).toBeDefined();
    expect(post.position).toBe('post_history');

    const meta = readLumirealmPresetMeta(preset.metadata)!;
    expect(meta.prompt_owner).toBe(true);
    expect(meta.mode).toBe('owned-verbatim');
    expect(meta.defaultVariables).toBe('mood=steady');
    expect(meta.postEndInnerFormat).toBe('Final raw end line');
    expect(meta.blockMeta?.[desc.id]?.type).toBe('description');
    expect(meta.blockMeta?.[post.id]?.type).toBe('postEverything');
    const an = blocks.find((b) => b.name === 'AN')!;
    expect(meta.blockMeta?.[an.id]?.defaultText).toBe('Default note');
  });

  test('older host emits legacy-translated blocks with captured raw source and baselines for later Tier A upgrade', async () => {
    const storage = makeMemoryStorage();
    let createdInput: any = null;
    const raw = {
      name: 'Compat Preset',
      promptTemplate: [
        { type: 'plain', role: 'system', name: 'Rule', text: '{{? 1 + 2}}' },
        { type: 'chat' },
      ],
    };

    const backend = setupRealmBackend({
      send: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
      importCardFromBytes: async () => {},
      importPreparedCard: async () => {},
      supportsOwnedPresets: () => false,
      presetSourceStorage: storage,
      createPreset: async (input) => {
        createdInput = input;
        return {
          id: 'preset-old-host',
          name: input.name,
          provider: input.provider,
          engine: input.engine ?? 'classic',
          parameters: input.parameters ?? {},
          prompt_order: input.prompt_order ?? [],
          prompts: {},
          metadata: input.metadata ?? {},
          cache_revision: 0,
          created_at: 0,
          updated_at: 0,
        };
      },
      deletePreset: async () => true,
      regexApi: { create: async (x) => ({ id: 'r1', ...x } as any), delete: async () => true },
    });

    const bytes = new TextEncoder().encode(JSON.stringify(raw));
    await backend.importAnyFormat(bytes, 'compat.risup', 'u1');

    expect(isLegacyRisuPreset(createdInput.metadata)).toBe(true);
    expect(isOwnedVerbatimPreset(createdInput.metadata)).toBe(false);
    const ruleBlock = createdInput.prompt_order.find((b: any) => b.name === 'Rule');
    expect(ruleBlock.content).toBe('{{risuCalc::1 + 2}}');
    const meta = readLumirealmPresetMeta(createdInput.metadata)!;
    expect(meta.mode).toBe('legacy-translated');
    expect(meta.sourceCaptured).toBe(true);
    expect(meta.blockMeta?.[ruleBlock.id]?.baselineSha256).toMatch(/^[0-9a-f]{64}$/);

    const archived = await readPresetSource(storage, 'u1', 'preset-old-host');
    expect(archived?.raw.name).toBe('Compat Preset');
    expect(await listPresetSourceIds(storage, 'u1')).toEqual(['preset-old-host']);

    const pruned = await pruneOrphanPresetSources(storage, 'u1', new Set());
    expect(pruned).toBe(1);
    expect(await readPresetSource(storage, 'u1', 'preset-old-host')).toBeNull();
  });
});

describe('Runtime preset evaluation and runtime trap fixes', () => {
  test('replaceSlotOnce matches sendChat string replacement on the first slot', () => {
    expect(replaceSlotOnce('[{{slot}}|{{slot}}]', 'cost $$5 and $& match')).toBe(
      '[cost $5 and {{slot}} match|{{slot}}]',
    );
  });

  test('sendChat has no display first-message flag in blocks or description text', () => {
    const turns = [
      { role: 'user' as const, content: 'Hi', createdAt: 1 },
      { role: 'assistant' as const, content: 'Hello', createdAt: 2 },
    ];
    for (const messages of [[], turns]) {
      const base = {
        chatId: 'chat', userName: 'User', charName: 'Aria', personaText: '', authorsNote: '',
        character: { description: 'Flag={{isfirstmsg}} {{role}}' },
        chat: { messages, messageCount: messages.length + 1 }, variables: {}, positionPt: {},
      };
      expect(evaluateOwnedPresetBlock({
        ...base, promptBlock: { id: 'plain', role: 'user' },
        template: '{{role}} {{isfirstmessage}}{{#if {{isfirstmsg}}}}Intro{{/if}}',
      })).toBe('user 0');
      expect(evaluateOwnedPresetBlock({
        ...base, blockMeta: { type: 'description', itemIndex: 0, baselineSha256: '' },
        template: '[{{slot}}] {{isfirstmsg}}',
      })).toBe('[Flag=0 null] 0');
    }
  });

  test('memory block skips resolvePositionSlots while plain block runs depth-5 expansion', () => {
    const common = {
      chatId: 'c1',
      userName: 'User',
      charName: 'Aria',
      personaText: '',
      authorsNote: '',
      memoryContent: 'Past summary',
      character: {},
      chat: { messages: [] },
      variables: {},
      positionPt: { slot1: 'Expanded {{? 1 + 1}}' },
    };
    const memOut = evaluateOwnedPresetBlock({
      ...common,
      template: '{{position::slot1}}|{{slot}}',
      blockMeta: { itemIndex: 0, type: 'memory', baselineSha256: '' },
    });
    expect(memOut).toBe('{{position::slot1}}|Past summary');

    const plainOut = evaluateOwnedPresetBlock({
      ...common,
      template: '{{position::slot1}}',
      blockMeta: { itemIndex: 1, type: 'plain', type2: 'normal', baselineSha256: '' },
    });
    expect(plainOut).toBe('Expanded 2');
  });

  test('macroInterceptor supports active === null for non-Risu cards, overrides stale toggle prefs, and throws loudly', async () => {
    let macroHandler: ((ctx: any) => Promise<any>) | null = null;
    (globalThis as { spindle?: unknown }).spindle = {
      host: { capabilities: { [OWNED_PRESET_CAPABILITY]: 2 } },
      registerMacroInterceptor(handler: any) { macroHandler = handler; },
      registerMessageContentProcessor() {},
      registerInterceptor() {},
      registerWorldInfoInterceptor() {},
      registerContextHandler() {},
      userStorage: {
        getJson: async () => ({ toggle_mode: '0' }),
        setJson: async () => {},
      },
    };

    createLumiInterceptors({
      activeCardByChat: new Map(),
      captureUserId() {},
      ensureActiveCardForChat: async () => null,
      getCachedSettingsSync: () => ({ legacyMediaFindings: false }),
      modulesByNamespaceFromCard: () => null,
      log: { info() {}, warn() {}, error() {}, trace() {}, debug() {} },
      errMsg: String,
    } as unknown as CreateLumiInterceptorsDeps).registerAll();

    const { preset } = translateRisuPreset({
      name: 'Owned Runtime',
      templateDefaultVariables: 'fallback_v=from-preset',
      promptTemplate: [
        {
          type: 'plain',
          type2: 'normal',
          role: 'system',
          name: 'Block1',
          text: 't={{getglobalvar::toggle_mode}}|v={{getvar::fallback_v}}|id={{lastmessageid}}|pt={{position::ep}}|role={{role}}',
        },
        { type: 'chat' },
      ],
    }, 'owned.risup', { owned: true });
    const blk = preset.prompt_order!.find((b) => b.name === 'Block1')!;

    const context = {
      template: blk.content,
      sourceHint: 'prompt_source:preset_block',
      sourceOwner: { extensionIdentifier: 'lumirealm' },
      assemblyId: 'asm-1',
      commit: false,
      phase: 'prompt',
      userId: 'u1',
      env: {
        commit: false,
        names: { user: 'Traveler', char: 'NonRisuChar' },
        character: { name: 'NonRisuChar', description: 'Plain desc', personality: '', scenario: '', persona: 'Scout' },
        chat: { id: 'non-risu-chat', messageCount: 2, lastMessageId: 1 },
        system: {},
        variables: { local: {}, global: {}, chat: {} },
        promptBlock: { id: blk.id, name: blk.name, marker: blk.marker, role: blk.role, position: blk.position, depth: blk.depth },
        dynamicMacros: {},
        extra: {
          presetId: 'p-1',
          presetMetadata: preset.metadata,
          promptVariables: { toggle_mode: '1' },
          promptVariableDefaults: { toggle_mode: '0' },
          messages: [
            { id: 'm0', role: 'assistant', content: 'Greeting', is_user: false, is_greeting: true, index_in_chat: 0, hidden: false },
            { id: 'm1', role: 'user', content: 'First real turn', is_user: true, is_greeting: false, index_in_chat: 1, hidden: false },
          ],
          activatedWorldInfoEntries: [
            { id: 'w1', content: '@@position pt_ep\n{{? 3 * 4}}', order_value: 10, position: 8, outlet_name: null, extensions: {} },
          ],
        },
      },
    };
    const capabilities = (globalThis as any).spindle.host.capabilities;
    capabilities[OWNED_PRESET_CAPABILITY] = 1;
    await expect(macroHandler!(context)).rejects.toThrow('Update Lumiverse');
    capabilities[OWNED_PRESET_CAPABILITY] = 2;
    const res = await macroHandler!(context);

    expect(typeof res).toBe('string');
    expect(res).toBe('t=1|v=from-preset|id=0|pt=12|role=system');

    const target = { id: 'w1', content: 'Base', slotName: 'ep', order_value: 10, comment: 'hero' };
    const injector = (content: string, order_value: number, priority: number) => ({
      content, order_value, priority, ownerData: { injectLore: 'hero', operation: 'append', param: '' },
    });
    const extra = { ...context.env.extra, activatedWorldInfoEntries: [
      { ...target, id: 'w2', content: 'Other', order_value: 5 }, target,
      injector('Next', 10, 50), injector('{{char}}', 15, 1),
    ] };
    const injected = { ...context, env: { ...context.env, extra } };
    expect(await macroHandler!(injected)).toContain('pt=Other\nBase NonRisuChar Next|');
    expect(await macroHandler!(injected)).toContain('pt=Other\nBase NonRisuChar Next|');
    expect(target.content).toBe('Base');

    setDecoratorBuffers('non-risu-chat', { injectAt: [], positionPt: { ep: 'stale' } });
    try {
      const withoutSnapshot = { ...context.env.extra, activatedWorldInfoEntries: undefined };
      const preview = await macroHandler!({ ...context, env: { ...context.env, extra: withoutSnapshot } });
      expect(preview).toBe('t=1|v=from-preset|id=0|pt=|role=system');
    } finally {
      clearDecoratorBuffers('non-risu-chat');
    }

    const speaker = translateRisuPreset({
      name: 'Speaker', promptTemplate: [{ type: 'chat' }], promptSettings: { sendName: true },
      groupTemplate: '[{{char}}] {{slot}}', groupOtherBotRole: 'user',
    }, 'speaker.risup', { owned: true }).preset;
    const defaultSpeaker = translateRisuPreset({
      name: 'Default', promptTemplate: [{ type: 'chat' }], promptSettings: { sendName: true },
    }, 'default.risup', { owned: true }).preset;
    expect(speaker.prompts).toMatchObject({ promptBehavior: { ownerHistory: 'all' } });
    expect(preset.prompts).toMatchObject({ promptBehavior: { ownerHistory: 'macros' } });
    const renderHistory = (metadata: unknown, turns: unknown[]) => macroHandler!({
      ...context, sourceHint: 'prompt_source:preset_history',
      template: '<START>\n{{user}}: Hi {{char}}\n<bot>: Yes\nMore',
      env: { ...context.env, promptBlock: undefined, extra: {
        ...context.env.extra, presetMetadata: metadata, presetHistoryTurns: turns,
      } },
    });
    expect(await renderHistory(speaker.metadata, [
      { role: 'assistant', content: 'Hello {{user}}', greeting: true },
      { role: 'user', content: 'Hello $$', greeting: false },
    ])).toMatchObject({ history: {
      examples: [
        { role: 'system', content: '[Start a new chat]' },
        { role: 'user', content: 'Hi NonRisuChar', name: 'example_user' },
        { role: 'assistant', content: 'Yes\nMore', name: 'example_assistant' },
      ],
      turns: [
        { role: 'assistant', content: 'NonRisuChar: Hello Traveler', nameAdded: true },
        { role: 'user', content: '[NonRisuChar] Hello $' },
      ],
    } });
    expect(await renderHistory(preset.metadata, [
      { role: 'user', content: '{{//dragon}}' },
      { role: 'assistant', content: '{{comment:dragon}}' },
      { role: 'assistant', content: '{{role}}:<Thoughts>hidden</Thoughts>Yes' },
      { role: 'user', content: '{{role}}:Ask' },
    ])).toMatchObject({ history: { turns: [
      { role: 'user', content: '{{//dragon}}' },
      { role: 'assistant', content: '' },
      { role: 'assistant', content: 'null:Yes' },
      { role: 'user', content: 'null:Ask' },
    ] } });
    expect(await renderHistory(preset.metadata, [
      { role: 'assistant', greeting: true, content: 'Hi <USER>, I am <CHAR>' },
      { role: 'user', content: 'Hi <bot> and <User>' },
      { role: 'assistant', content: 'A{#if 0\nSkip#}B{#if 1\nShow#}' },
    ])).toMatchObject({ history: { turns: [
      { role: 'assistant', content: 'Hi Traveler, I am NonRisuChar' },
      { role: 'user', content: 'Hi NonRisuChar and Traveler' },
      { role: 'assistant', content: 'ABShow' },
    ] } });
    expect(await renderHistory(defaultSpeaker.metadata, [{ role: 'assistant', content: 'Hello' }]))
      .toMatchObject({ history: { turns: [{ role: 'user', content: "<NonRisuChar's Message>\nHello\n</NonRisuChar's Message>" }] } });
    await expect(renderHistory(preset.metadata, [{ role: 'wrong', content: 'x' }])).rejects.toThrow(TypeError);

    const memory = async (enabled: boolean) => macroHandler!({
      ...context, template: '<M>{{slot}}</M>',
      env: {
        ...context.env,
        promptBlock: { ...context.env.promptBlock, id: 'memory' },
        extra: {
          ...context.env.extra,
          presetMetadata: { lumirealm: { mode: 'owned-verbatim', prompt_owner: true,
            blockMeta: { memory: { itemIndex: 0, type: 'memory', baselineSha256: '' } } } },
          memory: { enabled, formatted: 'Recall {{user}}' },
        },
      },
    });
    expect(await memory(true)).toBe('<M>Recall {{user}}</M>');
    expect(await memory(false)).toBe('');

    // Owned preset regex on non-Risu card also resolves cleanly without activeCardByChat.
    const rxRes = await macroHandler!({
      template: '{{getglobalvar::toggle_mode}}:{{char}}',
      sourceHint: 'regex_script:replace',
      sourceOwner: { extensionIdentifier: 'lumirealm' },
      commit: false,
      phase: 'prompt',
      userId: 'u1',
      env: {
        commit: false,
        names: { user: 'Traveler', char: 'NonRisuChar' },
        character: { name: 'NonRisuChar' },
        chat: { id: 'non-risu-chat', messageCount: 1, lastMessageId: 0 },
        system: {},
        variables: { local: {}, global: {}, chat: {} },
        dynamicMacros: {},
        extra: { presetId: 'p-1', promptVariables: { toggle_mode: '1' } },
      },
    });
    expect(rxRes).toEqual({ text: '1:NonRisuChar', touchedVars: ['global:toggle_mode'], volatile: false });

    (globalThis as any).spindle.userStorage.getJson = async () => ({ toggle_mode: '1' });
    const toggle = (value: string, commit: boolean) => macroHandler!({
      ...context, commit, template: '{{getglobalvar::toggle_mode}}',
      env: { ...context.env, commit, extra: {
        ...context.env.extra, presetId: 'p-2', promptVariables: { toggle_mode: value },
      } },
    });
    expect(await toggle('0', false)).toBe('1');
    expect(await toggle('2', false)).toBe('2');
    expect(await toggle('0', true)).toBe('1');
    expect(await toggle('1', true)).toBe('1');
    expect(await toggle('0', false)).toBe('0');
    expect(await toggle('0', true)).toBe('0');

    // Loud error propagation on owned source when storage throws.
    (globalThis as any).spindle.userStorage.getJson = async () => { throw new Error('storage boom'); };
    await expect(macroHandler!({
      template: '{{char}}',
      sourceHint: 'prompt_source:preset_block',
      sourceOwner: { extensionIdentifier: 'lumirealm' },
      commit: false,
      phase: 'prompt',
      userId: 'u1',
      env: {
        commit: false,
        names: { user: 'U', char: 'C' },
        character: { name: 'C' },
        chat: { id: 'non-risu-chat' },
        system: {},
        variables: { local: {}, global: {}, chat: {} },
        promptBlock: { id: blk.id, name: blk.name, marker: null, role: 'system', position: 'pre_history', depth: 0 },
        dynamicMacros: {},
        extra: { presetId: 'p-1', presetMetadata: preset.metadata },
      },
    })).rejects.toThrow('storage boom');
  });

  test('worldInfoInterceptor emits outlet_only placement for inline pt_* entries on non-Risu cards when host supports owned presets', async () => {
    let wiHandler: ((ctx: any) => Promise<any>) | null = null;
    (globalThis as { spindle?: unknown }).spindle = {
      host: { capabilities: { [OWNED_PRESET_CAPABILITY]: 2 } },
      registerMacroInterceptor() {},
      registerMessageContentProcessor() {},
      registerInterceptor() {},
      registerWorldInfoInterceptor(handler: any) { wiHandler = handler; },
      registerContextHandler() {},
    };

    createLumiInterceptors({
      activeCardByChat: new Map(),
      captureUserId() {},
      ensureActiveCardForChat: async () => null,
      getCachedSettingsSync: () => ({ legacyMediaFindings: false }),
      modulesByNamespaceFromCard: () => null,
      log: { info() {}, warn() {}, error() {}, trace() {}, debug() {} },
      errMsg: String,
    } as unknown as CreateLumiInterceptorsDeps).registerAll();

    const native = await wiHandler!({
      chatId: 'native', userId: 'u1', messages: [], chatMetadata: {}, activationSettings: {},
      entries: [{ id: 'native-entry', content: '@@ heading\nBody', extensions: {} }],
    });
    expect(native).toBeUndefined();
    const result = await wiHandler!({
      ownsPreset: true,
      chatId: 'non-risu-chat',
      characterId: 'plain-char',
      userId: 'u1',
      chatTurn: 1,
      chatMetadata: {},
      activationSettings: { globalScanDepth: 4, maxRecursionPasses: 3 },
      messages: [{ role: 'user', content: 'trigger', is_user: true, is_greeting: false }],
      entries: [
        {
          id: 'e-pt',
          disabled: false,
          comment: 'Slot',
          key: ['trigger'],
          keysecondary: [],
          content: '@@position pt_hero\nHero body',
          priority: 100,
          extensions: {},
        },
      ],
    });

    expect(result.disabled).toBeUndefined();
    expect(result.mutated).toEqual([
      { id: 'e-pt', content: 'Hero body', placement: { type: 'outlet_only', slotName: 'hero' } },
    ]);

    const ptMap = extractPositionPtFromActivatedEntries([
      { id: 'e-pt', content: '@@position pt_hero\nHero body', order_value: 20, position: 8, outlet_name: null, extensions: {} },
      { id: 'e-pt-2', content: '@@position pt_hero\nEarlier body', order_value: 10, position: 8, outlet_name: null, extensions: {} },
    ]);
    expect(ptMap).toEqual({ hero: 'Earlier body\nHero body' });
  });

  test('loadLoreBookV3Prompt counts inactive and cross-book rows in unnamed injection targets', () => {
    const card = { content: 'Card', sourceOrder: 0, extensions: { _risu_array_index: 0 } };
    const chat = { content: 'Chat', sourceOrder: 2, activationOrder: 1, order_value: 30,
      extensions: { _risu_array_index: 0, _risu_chat_local: true } };
    const moduleEntry = { content: 'Module', comment: 'Explicit', sourceOrder: 3, extensions: { _risu_array_index: 0 } };
    const edit = (index: number, content: string) => ({
      content, ownerData: { injectLore: 'lorebook ' + index, operation: 'append', param: '' },
    });
    expect(mergeActivatedLore([card, chat, moduleEntry, edit(0, 'A'), edit(1, 'Inactive'), edit(2, 'B'), edit(3, 'Named')]))
      .toEqual([{ ...card, content: 'Card A' }, { ...chat, content: 'Chat B' }, moduleEntry]);
  });

  test('unnamed lore injectors use the source index and ignore missing targets', () => {
    const plain = { content: "Plain" };
    const namedByIndex = { content: "Numbered", extensions: { _risu_array_index: 7 } };
    const operation = "prepend";
    expect(mergeActivatedLore([
      plain, namedByIndex,
      { content: "Extra", ownerData: { injectLore: "lorebook 7", operation } },
      { content: "Missing", ownerData: { injectLore: "lorebook undefined", operation } },
    ])).toEqual([plain, { ...namedByIndex, content: "Extra Numbered" }]);
  });

  test('a source snapshot carries literal text after the first blank line', () => {
    const content = '@@position pt_literal\nFound';
    expect(extractPositionPtFromActivatedEntries([{ content, sourceOrder: 0 }])).toEqual({});
    expect(extractPositionPtFromActivatedEntries([{ content, sourceOrder: 0, slotName: 'actual' }]))
      .toEqual({ actual: content });
    expect(extractPositionPtFromActivatedEntries([{ content }])).toEqual({ literal: 'Found' });
  });

  test('fallback snapshot positions follow loadLoreBookV3Prompt suspension and precedence', () => {
    expect(extractPositionPtFromActivatedEntries([
      { content: '@@role user\n@@@position pt_skip\nPlain' },
      { content: '@@role bad\n@@@position pt_right\nAccepted' },
      { content: '@@position pt_skip\n@@position pt_last\nLast' },
      { content: 'Stored', extensions: { _risu_decorators: [
        { name: 'role', args: ['system'] }, { name: 'position', args: ['pt_skip'], fallback: true },
      ] } },
    ])).toEqual({ right: 'Accepted', last: 'Last' });
  });

  test('loadLoreBookV3Prompt reverses discovery order when an earlier row activates recursively', () => {
    const base = { order_value: 10, priority: 10, slotName: 'secret' };
    const late = { ...base, content: 'SECOND', activationOrder: 1, extensions: { _risu_array_index: 0 } };
    const early = { ...base, content: 'phoenix', activationOrder: 0, extensions: { _risu_array_index: 1 } };
    for (const rows of [[late, early], [early, late]]) {
      expect(extractPositionPtFromActivatedEntries(rows)).toEqual({ secret: 'SECOND\nphoenix' });
    }
    expect(extractPositionPtFromActivatedEntries([{ ...late, priority: 50 }, early])).toEqual({
      secret: 'phoenix\nSECOND',
    });
  });

  test('loadLoreBookV3Prompt concatenates books before reversing ties between positions', () => {
    const base = { order_value: 10, priority: 10, slotName: 'hero' };
    const card = { ...base, content: 'Card', world_book_id: 'card', extensions: { _risu_array_index: 8 } };
    const chat = { ...base, content: 'Chat', world_book_id: 'local', extensions: { _risu_array_index: 0, _risu_chat_local: true } };
    const module = { ...base, content: 'Module', world_book_id: 'extra', extensions: { _risu_array_index: 2, _risu_module_id: 'm' } };
    for (const rows of [[card, chat, module], [chat, module, card], [module, chat, card]]) {
      expect(extractPositionPtFromActivatedEntries(rows)).toEqual({ hero: 'Module\nChat\nCard' });
    }
  });

  test('reverses loadLoreBookV3Prompt priority and source-index ties independent of row order', () => {
    const entry = (name: string, priority: number, index: number) => ({
      content: '@@position pt_list\n' + name, priority, order_value: 10, extensions: { _risu_array_index: index },
    });
    const first = entry('first', 20, 0);
    const second = entry('second', 10, 1);
    const third = entry('third', 10, 2);
    for (const rows of [[third, first, second], [first, second, third], [second, third, first]]) {
      expect(extractPositionPtFromActivatedEntries(rows)).toEqual({ list: 'third\nsecond\nfirst' });
    }
  });

  test('runCurrentChatFunction resolves stored turns in order without formatting names or writing to the chat', async () => {
    const { prepareRisuMessageFrame, renderRisuHistory } = await import('../../../src/core/preset/risu-history.js');
    const variables = { chat: { count: '1', token: '{{char}}' } };
    const input = {
      template: '', chatId: 'frame', userName: 'User', charName: 'Aria', personaText: '', authorsNote: '',
      character: {}, chat: { messages: [] }, variables, positionPt: {},
    };
    const source = [
      { role: 'user', content: 'Hi {{char}}{{addvar::count::2}}' },
      { role: 'assistant', content: '{{previous_chat_log::0}} {{getvar::count}} {{getvar::token}}' },
    ];
    const result = prepareRisuMessageFrame(input, source);
    expect(result.turns.map(m => m.content)).toEqual(['Hi Aria', 'Hi Aria 3 {{char}}']);
    expect(result.variables).toEqual({ count: '3' });
    expect(renderRisuHistory(input, result.turns).turns[1]?.content).toBe('Hi Aria 3 Aria');
    expect(source[0]?.content).toBe('Hi {{char}}{{addvar::count::2}}');
    expect(variables.chat.count).toBe('1');
    expect(() => prepareRisuMessageFrame(input, [null])).toThrow();
  });

  test('authornote uses the first non-empty template default for CBS reads, including nested calls', () => {
    const { preset } = translateRisuPreset({ promptTemplate: [
      { type: 'plain', text: '{{authornote}}' },
      { type: 'authornote', defaultText: '' },
      { type: 'authornote', defaultText: 'Dear {{user}}' },
      { type: 'authornote', defaultText: 'Other' },
      { type: 'chat' },
    ] }, 'notes.risup', { owned: true });
    const render = (authorsNote: string) => evaluateOwnedPresetBlock({
      template: '{{authornote}}|{{author_note}}', presetMeta: readLumirealmPresetMeta(preset.metadata),
      chatId: 'chat', userName: 'Kai', charName: 'Aria', personaText: '', authorsNote,
      character: {}, chat: { messages: [] }, variables: {}, positionPt: {},
    });
    expect(render('')).toBe('Dear Kai|Dear Kai');
    expect(render('Live {{char}}')).toBe('Live Aria|Live Aria');
  });

  test('getAuthorNoteDefaultText shares the first default even if empty, then falls back per wrapper', () => {
    const render = (first: string, authorsNote = '') => {
      const { preset, blockMeta } = translateRisuPreset({ promptTemplate: [
        { type: 'authornote', defaultText: first },
        { type: 'authornote', defaultText: 'Later', innerFormat: '[{{slot}}]' },
        { type: 'chat' },
      ] }, 'notes.risup', { owned: true });
      const second = Object.values(blockMeta).find(b => b.itemIndex === 1)!;
      return evaluateOwnedPresetBlock({
        template: '[{{slot}}]', blockMeta: second, presetMeta: readLumirealmPresetMeta(preset.metadata),
        chatId: 'chat', userName: 'User', charName: 'Char', personaText: '', authorsNote,
        character: { description: '', personality: '', scenario: '' }, chat: { messages: [] },
        variables: {}, positionPt: {},
      });
    };
    expect(render('Pacing')).toBe('[Pacing]');
    expect(render('')).toBe('');
    expect(render('Pacing', 'Live')).toBe('[Live]');
    expect(render('{{comment::hidden}}')).toBe('[Later]');
  });

  test('sendChat uses explicit switches for conditional blocks and jbtoggled', () => {
    const evalBlock = (type: string, enabled?: boolean) => evaluateOwnedPresetBlock({
      template: 'switch={{jbtoggled}}', blockMeta: { itemIndex: 0, type, baselineSha256: '' },
      presetMeta: enabled === undefined ? {} : { promptSettings: { jailbreakToggle: enabled, chainOfThought: enabled } },
      chatId: 'chat', userName: 'User', charName: 'Char', personaText: '', authorsNote: '',
      character: { description: '', personality: '', scenario: '' }, chat: { messages: [] },
      variables: {}, positionPt: {},
    });
    expect(evalBlock('plain')).toBe('switch=0');
    for (const type of ['jailbreak', 'cot']) {
      expect(evalBlock(type)).toBe('');
      expect(evalBlock(type, false)).toBe('');
      expect(evalBlock(type, true)).toBe('switch=1');
    }
  });

  test('sendChat uses the enabled block location for the global note and skips the default instruction', () => {
    for (const type of ['jailbreak', 'cot']) {
      const { preset, blockMeta } = translateRisuPreset({
        promptTemplate: [{ type, type2: 'globalNote', role: 'system', text: 'J' }, { type: 'chat' }],
        jailbreakToggle: type === 'jailbreak', chainOfThought: type === 'cot',
      }, 'conditional.risup', { owned: true });
      const blocks = preset.prompt_order!;
      const render = (block: typeof blocks[number]) => evaluateOwnedPresetBlock({
        template: block.content, blockMeta: blockMeta[block.id]!, presetMeta: readLumirealmPresetMeta(preset.metadata),
        chatId: 'chat', userName: 'User', charName: 'Char', personaText: '', authorsNote: '',
        character: { description: '', personality: '', scenario: '', postHistoryInstructions: 'G[{{original}}]' },
        chat: { messages: [] }, variables: {}, positionPt: {},
        activatedEntries: [
          { content: 'Extra', ownerData: { injectAt: type, operation: 'append' } },
          { content: 'Wrong', ownerData: { injectAt: 'globalNote', operation: 'append' } },
        ],
      });
      if (type === 'cot') {
        const lead = blocks.find(b => b.name === 'Default instruction')!;
        expect(render(lead)).toBe(lead.content);
      }
      expect(render(blocks[0]!)).toBe('G[J Extra] Extra');
    }
  });

  test('sendChat distinguishes globalNote and legacy main substitution from a template main block', () => {
    const out = evaluateOwnedPresetBlock({
      template: 'Price $$50 and $& literal {{original}}',
      blockMeta: { itemIndex: 0, type: 'plain', type2: 'globalNote', baselineSha256: '' },
      chatId: 'c-dollar',
      userName: 'U',
      charName: 'C',
      personaText: '',
      authorsNote: '',
      character: {
        description: '',
        personality: '',
        scenario: '',
        postHistoryInstructions: 'Wrap[{{original}}]',
      },
      chat: { messageCount: 0, messages: [] },
      variables: {},
      positionPt: {},
    });
    expect(out).toBe('Wrap[Price $50 and {{original}} literal {{original}}]');

    const mainOut = (raw: Record<string, unknown>) => evaluateOwnedPresetBlock({
      template: 'Cost $$99 $&',
      presetMeta: translateRisuPreset(raw, 'main.risup', { owned: true }).preset.metadata!['lumirealm'] as LumirealmPresetMetadata,
      blockMeta: { itemIndex: 0, type: 'plain', type2: 'main', baselineSha256: '' },
      chatId: 'c-dollar',
      userName: 'U',
      charName: 'C',
      personaText: '',
      authorsNote: '',
      character: {
        description: '',
        personality: '',
        scenario: '',
        mainPrompt: 'Head({{original}})',
      },
      chat: { messageCount: 0, messages: [] },
      variables: {},
      positionPt: {},
    });
    const raw = { mainPrompt: 'Cost $$99 $&' };
    expect(mainOut({ ...raw, promptTemplate: [{ type: 'plain', type2: 'main', text: raw.mainPrompt }] })).toBe(raw.mainPrompt);
    expect(mainOut(raw)).toBe('Head(Cost $99 {{original}})');
  });

  test('macro-interceptor-cache never caches volatile results', () => {
    cacheMacroInterceptor('chat-1', '{{random::a,b}}', false, 'ctx', 'a', [], true);
    expect(lookupMacroInterceptor('chat-1', '{{random::a,b}}', false, 'ctx')).toBeNull();
    cacheMacroInterceptor('chat-1', '{{char}}', false, 'ctx', 'Aria', [], false);
    expect(lookupMacroInterceptor('chat-1', '{{char}}', false, 'ctx')?.result).toBe('Aria');
  });

  test('selectPresetScopedRegexRows enforces per-chat preset override without running other presets', () => {
    const rows = [
      { id: 'r-global', disabled: false, preset_id: null, metadata: {} },
      { id: 'r-preset-a', disabled: false, preset_id: 'preset-a', metadata: {} },
      { id: 'r-preset-b-suspended', disabled: true, preset_id: 'preset-b', metadata: { lumirealm_preset_inactive: true } },
      { id: 'r-preset-b-user-off', disabled: true, preset_id: 'preset-b', metadata: {} },
    ];
    expect(selectPresetScopedRegexRows(rows, 'preset-b').map((r) => r.id)).toEqual([
      'r-global',
      'r-preset-b-suspended',
    ]);
  });
});
