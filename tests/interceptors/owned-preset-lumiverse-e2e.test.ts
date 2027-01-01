import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mapLoreBookEntry } from '../../src/core/mappers/lorebook.js';
import { loreBookSchema } from '../../src/core/schemas/lorebook.js';
import { readLorePlace } from '../../src/core/preset/request-markers.js';
import { translateRisuPreset } from '../../src/core/preset/risup-translator.js';
import { OWNED_PRESET_CAPABILITY } from '../../src/core/preset/owned-metadata.js';
import { createLumiInterceptors, type CreateLumiInterceptorsDeps } from '../../src/interceptors/lumi-hooks.js';
import { createReadonlyResolver } from '../../src/state/chat/readonly-resolver.js';
import { resetMacroInterceptorCache } from '../../src/state/chat/macro-interceptor-cache.js';
import { resetPresetToggleValues } from '../../src/state/variables/preset-toggle-values.js';

const LUMIVERSE_DIR = process.env['LUMIVERSE_DIR'] ?? '';
const hasLumiverse = Boolean(
  LUMIVERSE_DIR && existsSync(join(LUMIVERSE_DIR, 'src', 'services', 'prompt-assembly.service.ts')),
);

const savedSpindle = (globalThis as { spindle?: unknown }).spindle;

describe.if(hasLumiverse)('End-to-end owned preset evaluation through Lumiverse assemblePrompt', () => {
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()!();
    (globalThis as { spindle?: unknown }).spindle = savedSpindle;
    resetMacroInterceptorCache();
    resetPresetToggleValues();
  });

  async function loadLumiverseModules() {
    const load = (rel: string) => import(pathToFileURL(join(LUMIVERSE_DIR, rel)).href);
    const [
      dbMod,
      macrosMod,
      macroIntMod,
      wiIntMod,
      charMod,
      chatMod,
      personaMod,
      presetMod,
      assemblyMod,
      settingsMod,
      wbMod,
      charWbMod,
      regexMod,
    ] = await Promise.all([
      load('src/db/connection.ts'),
      load('src/macros/index.ts'),
      load('src/spindle/macro-interceptor.ts'),
      load('src/spindle/world-info-interceptor.ts'),
      load('src/services/characters.service.ts'),
      load('src/services/chats.service.ts'),
      load('src/services/personas.service.ts'),
      load('src/services/presets.service.ts'),
      load('src/services/prompt-assembly.service.ts'),
      load('src/services/settings.service.ts'),
      load('src/services/world-books.service.ts'),
      load('src/utils/character-world-books.ts'),
      load('src/services/regex-scripts.service.ts'),
    ]);
    return {
      dbMod,
      macrosMod,
      macroIntMod,
      wiIntMod,
      charMod,
      chatMod,
      personaMod,
      presetMod,
      assemblyMod,
      settingsMod,
      wbMod,
      charWbMod,
      regexMod,
    };
  }

  function wireLumiRealmIntoLumiverse(
    mods: Awaited<ReturnType<typeof loadLumiverseModules>>,
    userId: string,
    storedTogglePrefs: Record<string, string> | (() => never) = { toggle_mode: '0' },
  ): void {
    (globalThis as { spindle?: unknown }).spindle = {
      host: { capabilities: { [OWNED_PRESET_CAPABILITY]: 2 } },
      registerMacroInterceptor(handler: any, priority: number, options: { handlesOwnedSources: boolean }) {
        const unreg = mods.macroIntMod.macroInterceptorChain.register({
          extensionId: 'install-lumirealm',
          extensionIdentifier: 'lumirealm',
          handlesOwnedSources: options.handlesOwnedSources,
          userId,
          priority,
          handler,
        });
        cleanups.push(unreg);
      },
      registerWorldInfoInterceptor(handler: any, priority: number) {
        const unreg = mods.wiIntMod.worldInfoInterceptorChain.register({
          extensionId: 'install-lumirealm',
          extensionIdentifier: 'lumirealm',
          userId,
          priority,
          handler,
        });
        cleanups.push(unreg);
      },
      registerMessageContentProcessor() {},
      registerInterceptor() {},
      registerContextHandler() {},
      chats: {
        get: async (id: string) => mods.chatMod.getChat(userId, id),
        update: async (id: string, patch: object) => mods.chatMod.updateChat(userId, id, patch),
      },
      chat: { getMessages: async (id: string) => mods.chatMod.getMessages(userId, id)
        .map((m: { is_user: boolean }) => ({ ...m, role: m.is_user ? 'user' : 'assistant' })) },
      characters: { get: async (id: string) => mods.charMod.getCharacter(userId, id) },
      personas: { getActive: async () => mods.personaMod.getDefaultPersona(userId) },
      userStorage: {
        getJson: async () => (typeof storedTogglePrefs === 'function' ? storedTogglePrefs() : storedTogglePrefs),
        setJson: async () => {},
      },
    };

    const deps = {
      activeCardByChat: new Map(),
      captureUserId() {},
      ensureActiveCardForChat: async () => null,
      getCachedSettingsSync: () => ({ legacyMediaFindings: false }),
      modulesByNamespaceFromCard: () => null,
      log: { info() {}, warn() {}, error() {}, trace() {}, debug() {} },
      errMsg: String,
    } as unknown as CreateLumiInterceptorsDeps;
    createLumiInterceptors({ ...deps, resolveReadonlyMany: createReadonlyResolver(deps).resolveMany }).registerAll();
  }

  test('runs verbatim Risu preset on non-Risu card with pinned WI, #when, dynamic macros, pt_ recursion/budget, opaque output, and squash', async () => {
    const mods = await loadLumiverseModules();
    const USER_ID = 'e2e-user-1';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    const baselinePath = join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql');
    db.run(await Bun.file(baselinePath).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());

    wireLumiRealmIntoLumiverse(mods, USER_ID, { toggle_mode: '0' });

    const book = mods.wbMod.createWorldBook(USER_ID, { name: 'E2E Lore' });
    mods.wbMod.createEntry(USER_ID, book.id, {
      comment: 'PinnedBefore',
      constant: true,
      position: 7,
      wi_marker: 'char_description',
      wi_marker_side: 'before',
      content: 'Pinned BEFORE desc',
    });
    mods.wbMod.createEntry(USER_ID, book.id, {
      comment: 'PinnedAfter',
      constant: true,
      position: 7,
      wi_marker: 'char_description',
      wi_marker_side: 'after',
      content: 'Pinned AFTER desc',
    });
    mods.wbMod.createEntry(USER_ID, book.id, {
      comment: 'PtTrigger',
      key: ['dragon'],
      content: '@@position pt_chain\n{{position::leaf}} phoenix',
      position: 0,
      priority: 300,
      order_value: 10,
    });
    mods.wbMod.createEntry(USER_ID, book.id, {
      comment: 'PtRecursiveLeaf',
      key: ['phoenix'],
      content: '@@position pt_leaf\nCalc={{? 6 * 7}}',
      position: 0,
      priority: 250,
      order_value: 20,
    });
    mods.wbMod.createEntry(USER_ID, book.id, {
      comment: 'PtEvictedByBudget',
      key: ['dragon'],
      content: '@@position pt_chain\n' + 'Oversized '.repeat(400),
      position: 0,
      priority: 1,
      order_value: 30,
    });

    for (const [i, [key, body]] of [
      ['phoenix', 'SECOND'], ['dragon', 'phoenix'], ['dragon', 'THIRD'],
    ].entries()) {
      const row = mapLoreBookEntry(loreBookSchema.parse({
        key, secondkey: '', comment: 'Tie ' + i, insertorder: 10, mode: 'normal',
        content: '@@position pt_tie\n' + body, alwaysActive: false, selective: false,
      }), book.id, new Map(), 0, () => crypto.randomUUID(), i);
      mods.wbMod.createEntry(USER_ID, book.id, row);
    }

    mods.settingsMod.putSetting(USER_ID, 'worldInfoSettings', {
      maxTokenBudget: 120,
      maxRecursionPasses: 3,
    });

    const character = mods.charMod.createCharacter(USER_ID, {
      name: 'Aria',
      description: 'Base desc for {{char}}',
      personality: '{{getvar::empty_trait}}',
      scenario: '',
      system_prompt: 'Host auto system prompt must be suppressed',
      post_history_instructions: 'Host auto PHI must be suppressed',
      extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    mods.personaMod.createPersona(USER_ID, { name: 'Kael', description: 'Northern scout', is_default: true });
    const chat = mods.chatMod.createChat(USER_ID, {
      character_id: character.id,
      metadata: {
        chat_variables: { op: 'replace', empty_trait: '' },
        authors_note: { content: 'Focus on {{char}}', depth: 1, role: 'system' },
      },
    });
    mods.chatMod.createMessage(
      chat.id,
      { is_user: false, name: 'Aria', content: 'Opening greeting', extra: { greeting: true, greeting_index: 0 } },
      USER_ID,
    );
    mods.chatMod.createMessage(
      chat.id,
      { is_user: true, name: 'Kael', content: 'Tell me about the dragon' },
      USER_ID,
    );

    const { preset: translated } = translateRisuPreset({
      name: 'E2E Owned Preset',
      customPromptTemplateToggle: 'mode=Mode=switch',
      templateDefaultVariables: 'preset_v=from-preset',
      promptSettings: { postEndInnerFormat: 'Post end literal {{user}}' },
      promptTemplate: [
        {
          type: 'plain',
          type2: 'normal',
          role: 'system',
          name: 'DynamicBlock',
          text:
            'dyn={{{{getvar::op}}::Hello::l::L}}|' +
            'when={{#when::toggle::mode}}ON{{:else}}OFF{{/}}|' +
            'space={{#when::keep:: 1}}T{{:else}}F{{/}}|' +
            'malformed={{#when::and::1}}T{{:else}}F{{/}}|' +
            'id={{lastmessageid}}|' +
            'p0={{previous_chat_log::0}}|' +
            'pv={{getvar::preset_v}}|' +
            'pt={{position::chain}}|tie={{position::tie}}|' +
            'opaque={{slot}} <tag> <b>open\n\n\nkept',
        },
        { type: 'description', role2: 'user', name: 'Description', innerFormat: '<Card>\n{{slot}}\n</Card>' },
        { type: 'authornote', role2: 'system', name: 'AuthorNote', innerFormat: '<AN>{{slot}}</AN>' },
        { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
      ],
    }, 'e2e.risup', { owned: true });

    const toggleBlock = translated.prompt_order!.find((b) => b.marker === 'category' && b.variables?.length)!;
    const promptVariables = structuredClone(translated.metadata!['promptVariables'] as Record<string, Record<string, unknown>>);
    promptVariables[toggleBlock.id]!['toggle_mode'] = 1;

    const savedPreset = mods.presetMod.createPreset(USER_ID, {
      name: translated.name,
      provider: 'openai',
      metadata: {
        ...translated.metadata,
        promptVariables,
      },
      prompts: {
        promptBehavior: { emptySendNudge: '' },
        completionSettings: { squashSystemMessages: true },
      },
      prompt_order: translated.prompt_order as any,
    });

    const assembled = await mods.assemblyMod.assemblePrompt({
      userId: USER_ID,
      chatId: chat.id,
      generationType: 'normal',
      presetOverride: savedPreset,
      macroCommit: false,
      skipPromptRegex: false,
    });

    const contents = assembled.messages.map((m: { content: string }) => m.content);

    // DynamicBlock + AuthorNote are separated by PinnedBefore/Description/PinnedAfter, preserving opaque text and triple newlines.
    expect(contents[0]).toBe(
      'dyn=HeLLo|when=ON|space=F|malformed=F|id=0|p0=Tell me about the dragon|pv=from-preset|pt=Calc=42 phoenix|tie=SECOND\nTHIRD\nphoenix|opaque={{slot}} <tag> <b>open\n\n\nkept',
    );
    expect(contents[1]).toBe('Pinned BEFORE desc');
    expect(contents[2]).toBe('<Card>\nBase desc for Aria\n\nDescription of Aria: \n</Card>');
    expect(contents[3]).toBe('Pinned AFTER desc');
    expect(contents[4]).toBe('<AN>Focus on Aria</AN>');
    expect(contents[5]).toBe('Opening greeting');
    expect(contents[6]).toBe('Tell me about the dragon');
    expect(contents[7]).toBe('Post end literal {{user}}');

    const fullJoined = contents.join('\n');
    expect(fullJoined).not.toContain('Oversized');
    expect(fullJoined).not.toContain('Host auto system prompt must be suppressed');
    expect(fullJoined).not.toContain('Host auto PHI must be suppressed');

    const gated = mapLoreBookEntry(loreBookSchema.parse({
      key: 'dragon', secondkey: '', comment: 'Toggle', insertorder: 20, mode: 'normal', alwaysActive: false, selective: false,
      content: '@@position pt_cost\n{{#when::{{jbtoggled}}}}' + 'Long '.repeat(300) + '{{:else}}X{{/}}',
    }), book.id, new Map(), 0, () => crypto.randomUUID(), 3);
    mods.wbMod.createEntry(USER_ID, book.id, gated);
    for (const jailbreakToggle of [false, true]) {
      const { preset } = translateRisuPreset({ jailbreakToggle, promptTemplate: [
        { type: 'plain', role: 'system', text: 'C[{{position::cost}}]' },
        { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
      ] }, 'cost.risup', { owned: true });
      const presetOverride = mods.presetMod.createPreset(USER_ID, { ...preset, provider: 'openai' });
      const { messages } = await mods.assemblyMod.assemblePrompt({
        userId: USER_ID, chatId: chat.id, generationType: 'normal', presetOverride, macroCommit: false,
      });
      expect(messages[0].content).toBe(jailbreakToggle ? 'C[]' : 'C[X]');
    }
  }, 45_000);

  test('an unowned preset keeps its single activation slot when a card also has named lore', async () => {
    const mods = await loadLumiverseModules();
    const userId = 'native-lore';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());
    wireLumiRealmIntoLumiverse(mods, userId);
    const book = mods.wbMod.createWorldBook(userId, { name: 'Native' });
    for (const [i, content] of ['@@position pt_secret\nHidden slot', 'Visible lore'].entries()) {
      mods.wbMod.createEntry(userId, book.id, mapLoreBookEntry(loreBookSchema.parse({
        key: i ? 'dragon' : '', secondkey: '', comment: 'Entry', insertorder: 10 - i, mode: 'normal',
        content, alwaysActive: !i, selective: false,
      }), book.id, new Map(), 0, () => crypto.randomUUID(), i));
    }
    const character = mods.charMod.createCharacter(userId, {
      name: 'Aria', extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    const chat = mods.chatMod.createChat(userId, { character_id: character.id });
    mods.chatMod.createMessage(chat.id, { is_user: true, name: 'Kai', content: 'dragon' }, userId);
    const preset = mods.presetMod.createPreset(userId, {
      name: 'Unowned', provider: 'openai',
      prompt_order: ['world_info_before', 'chat_history'].map(marker => ({
        id: marker, marker, name: marker, role: 'system', enabled: true, content: '', position: 'pre_history', depth: 0,
      })),
    });
    for (const maxActivatedEntries of [0, 1]) {
      mods.settingsMod.putSetting(userId, 'worldInfoSettings', { maxActivatedEntries });
      const { messages } = await mods.assemblyMod.assemblePrompt({
        userId, chatId: chat.id, generationType: 'normal', presetOverride: preset, macroCommit: false,
      });
      const text = messages.map((m: { content: string }) => m.content).join('\n');
      expect(text).toContain('Visible lore');
      expect(text).not.toContain('Hidden slot');
    }
  }, 45_000);

  test('loadLoreBookV3Prompt edits the named description target even when ordinary lore has the same text', async () => {
    const mods = await loadLumiverseModules();
    const userId = 'destinations-user';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());
    wireLumiRealmIntoLumiverse(mods, userId);
    const book = mods.wbMod.createWorldBook(userId, { name: 'Destinations' });
    const rows = [
      ['Ordinary', 'Base', 20],
      ['Details', '@@position before_desc\nBase', 10],
      ['Edit', '@@inject_lore Details\nExtra', 30],
    ] as const;
    for (const [i, [comment, content, insertorder]] of rows.entries()) {
      const row = mapLoreBookEntry(loreBookSchema.parse({
        key: 'dragon', secondkey: '', comment, insertorder, mode: 'normal', content, alwaysActive: false, selective: false,
      }), book.id, new Map(), 0, () => crypto.randomUUID(), i);
      mods.wbMod.createEntry(userId, book.id, row);
    }
    const character = mods.charMod.createCharacter(userId, {
      name: 'Aria', description: 'Hero', extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    const chat = mods.chatMod.createChat(userId, { character_id: character.id });
    mods.chatMod.createMessage(chat.id, { is_user: true, name: 'Kai', content: 'dragon' }, userId);
    const { preset } = translateRisuPreset({ promptTemplate: [
      { type: 'description', role2: 'user', innerFormat: 'D[{{slot}}]' }, { type: 'lorebook' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ], promptSettings: { trimStartNewChat: true } }, 'destinations.risup', { owned: true });
    const saved = mods.presetMod.createPreset(userId, { ...preset, provider: 'openai' });
    for (const macroCommit of [false, true]) {
      const { messages } = await mods.assemblyMod.assemblePrompt({
        userId, chatId: chat.id, generationType: 'normal', presetOverride: saved, macroCommit,
      });
      expect(messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
        ['system', 'D[Base Extra]'], ['user', 'D[Hero]'], ['system', 'Base'], ['user', 'dragon'],
      ]);
    }
  }, 45_000);

  test('sendChat positionParser injects selected lore into the template before positions and CBS', async () => {
    const mods = await loadLumiverseModules();
    const userId = 'template-user';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());
    wireLumiRealmIntoLumiverse(mods, userId);
    const book = mods.wbMod.createWorldBook(userId, { name: 'Templates' });
    const entries = [
      '@@position pt_label\nToken',
      '@@exclude_keys moon\n@@inject_at description\n{{position::label}} {{char}}',
      '@@inject_lore Row 1\n!',
      '@@inject_at description\n' + 'Over '.repeat(500),
      '@@position after_desc\n@@inject_at main\nSide',
      '@@inject_at main\n@@inject_replace OLD\n{{char}}',
      '@@inject_at main\n@@inject_prepend\nFirst',
      '@@position pt_dual\n@@inject_at main\nTogether',
      '@@end\n@@inject_at main\nLast',
    ];
    for (const [i, content] of entries.entries()) {
      const row = mapLoreBookEntry(loreBookSchema.parse({
        key: i === 1 ? 'dragon' : '', secondkey: '', comment: 'Row ' + i, insertorder: i, mode: 'normal',
        content, alwaysActive: i !== 1, selective: false,
      }), book.id, new Map(), 0, () => crypto.randomUUID(), i);
      mods.wbMod.createEntry(userId, book.id, row);
    }
    mods.settingsMod.putSetting(userId, 'worldInfoSettings', { maxTokenBudget: 150 });
    const character = mods.charMod.createCharacter(userId, {
      name: 'Aria', description: 'Base', extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    const { preset } = translateRisuPreset({ promptTemplate: [
      { type: 'description', innerFormat: 'D[{{slot}}]' },
      { type: 'plain', type2: 'main', role: 'user', text: 'OLD OLD [{{position::dual}}]' },
      { type: 'lorebook' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ], promptSettings: { trimStartNewChat: true } }, 'template.risup', { owned: true });
    const saved = mods.presetMod.createPreset(userId, { ...preset, provider: 'openai' });
    for (const text of ['dragon moon', 'quiet', 'dragon sun']) {
      const chat = mods.chatMod.createChat(userId, { character_id: character.id });
      mods.chatMod.createMessage(chat.id, { is_user: true, name: 'Kai', content: text }, userId);
      for (const macroCommit of [false, true]) {
        const { messages } = await mods.assemblyMod.assemblePrompt({
          userId, chatId: chat.id, generationType: 'normal', presetOverride: saved, macroCommit,
        });
        const suffix = text === 'dragon sun' ? ' Token Aria !' : '';
        expect(messages.map((m: { content: string }) => m.content)).toEqual([
          'D[Base]' + suffix + '\n\nD[Side]' + suffix,
          'First Aria OLD [Together] Side Together Last', text, 'Last',
        ]);
      }
    }
  }, 45_000);

  test('loadLoreBookV3Prompt only remembers a real match on committed requests, even before budget eviction', async () => {
    const mods = await loadLumiverseModules();
    const userId = 'match-user';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());
    wireLumiRealmIntoLumiverse(mods, userId);
    const book = mods.wbMod.createWorldBook(userId, { name: 'Matches' });
    const add = (slot: string, directives: string, body = 'FOUND') => {
      const row = mapLoreBookEntry(loreBookSchema.parse({
        key: 'dragon', secondkey: '', comment: slot, insertorder: 1, mode: 'normal', alwaysActive: false, selective: false,
        content: '@@position pt_' + slot + '\n@@scan_depth 1\n' + directives + '\n' + body,
      }), book.id, new Map(), 0, () => crypto.randomUUID());
      return mods.wbMod.createEntry(userId, book.id, row).id;
    };
    const keep = add('keep', '@@exclude_keys moon\n@@activate_only_every 2\n@@keep_activate_after_match');
    const once = add('once', '@@additional_keys sun\n@@dont_activate_after_match', 'ONCE');
    const big = add('big', '@@additional_keys sun\n@@keep_activate_after_match', 'LONG '.repeat(150));
    mods.settingsMod.putSetting(userId, 'worldInfoSettings', { maxTokenBudget: 48 });
    const character = mods.charMod.createCharacter(userId, {
      name: 'Aria', extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    const chat = mods.chatMod.createChat(userId, { character_id: character.id, metadata: { chat_variables: { x: '1' } } });
    const append = (content: string) => mods.chatMod.createMessage(chat.id, { is_user: true, name: 'Kai', content }, userId);
    const variables = () => mods.chatMod.getChat(userId, chat.id)?.metadata.chat_variables;
    const { preset } = translateRisuPreset({ promptTemplate: [
      { type: 'plain', role: 'system', text: 'K=[{{position::keep}}] O=[{{position::once}}] B=[{{position::big}}]' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ], promptSettings: { trimStartNewChat: true } }, 'sticky.risup', { owned: true });
    const saved = mods.presetMod.createPreset(userId, { ...preset, provider: 'openai' });
    const request = async (macroCommit: boolean) => (await mods.assemblyMod.assemblePrompt({
      userId, chatId: chat.id, generationType: 'normal', presetOverride: saved, macroCommit,
    })).messages[0].content;
    append('dragon moon');
    expect(await request(true)).toBe('K=[] O=[] B=[]');
    append('quiet');
    expect(await request(true)).toBe('K=[] O=[] B=[]');
    expect(variables()).toEqual({ x: '1' });
    append('dragon sun');
    expect(await request(false)).toBe('K=[FOUND] O=[ONCE] B=[]');
    expect(variables()).toEqual({ x: '1' });
    expect(await request(true)).toBe('K=[FOUND] O=[ONCE] B=[]');
    expect(variables()).toEqual({ x: '1', ['__internal_ka_' + keep]: 'true', ['__internal_da_' + once]: 'true',
      ['__internal_ka_' + big]: 'true' });
    mods.settingsMod.putSetting(userId, 'worldInfoSettings', { maxTokenBudget: 500 });
    append('dragon sun moon');
    expect(await request(true)).toBe('K=[FOUND] O=[] B=[' + 'LONG '.repeat(150).trim() + ']');
  }, 45_000);

  test('runCurrentChatFunction resolves history before lore and block reads in the same assembly', async () => {
    const mods = await loadLumiverseModules();
    const userId = 'frame-user';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());
    wireLumiRealmIntoLumiverse(mods, userId);
    const book = mods.wbMod.createWorldBook(userId, { name: 'Frame' });
    const row = mapLoreBookEntry(loreBookSchema.parse({
      key: 'Aria', secondkey: '', comment: 'Slot', insertorder: 1, mode: 'normal',
      content: '@@position pt_name\n{{lastmessage}}', alwaysActive: false, selective: false,
    }), book.id, new Map(), 0, () => crypto.randomUUID(), 0);
    mods.wbMod.createEntry(userId, book.id, row);
    const character = mods.charMod.createCharacter(userId, {
      name: 'Aria', extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    const chat = mods.chatMod.createChat(userId, { character_id: character.id, metadata: { chat_variables: { x: '1' } } });
    const content = 'Hi {{char}}{{addvar::x::2}}';
    mods.chatMod.createMessage(chat.id, { is_user: true, name: 'Kai', content }, userId);
    mods.chatMod.createMessage(chat.id, { is_user: false, name: 'Aria', content: 'Answer {{getvar::x}}' }, userId);
    const { preset } = translateRisuPreset({ promptTemplate: [
      { type: 'plain', role: 'system', text: '{{previous_chat_log::0}}|{{position::name}}|{{getvar::x}}' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ], promptSettings: { trimStartNewChat: true } }, 'frame.risup', { owned: true });
    const saved = mods.presetMod.createPreset(userId, { ...preset, provider: 'openai' });
    for (const macroCommit of [false, true]) {
      const { messages } = await mods.assemblyMod.assemblePrompt({
        userId, chatId: chat.id, generationType: 'normal', presetOverride: saved, macroCommit,
      });
      expect(messages.map((m: { content: string }) => m.content)).toEqual(['Hi Aria|Answer 3|3', 'Hi Aria', 'Answer 3']);
    }
    expect(mods.chatMod.getMessages(userId, chat.id)[0]?.content).toBe(content);
    expect(mods.chatMod.getChat(userId, chat.id)?.metadata.chat_variables).toEqual({ x: '1' });
  }, 45_000);

  test('sendChat formats each description entry independently and joins owned lore with the preceding system message', async () => {
    const mods = await loadLumiverseModules();
    const userId = 'section-user';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());
    wireLumiRealmIntoLumiverse(mods, userId);
    const book = mods.wbMod.createWorldBook(userId, { name: 'Sections' });
    for (const [i, content] of [
      '@@position before_desc\nFirst',
      '@@position before_desc\nSecond {{char}}',
      '@@position after_desc\n@@role assistant\nEnd',
      'Lore {{char}}',
      '@@position pt_title\nTitle',
      '@@position personality\nTraits',
      '@@position scenario\nScene',
      '@@reverse_depth 0\nDepth {{position::title}}',
      '@@end\n@@role assistant\nLast {{position::title}}',
      '@@depth 0\n@@role user\nClosing {{position::title}}',
      '@@inject_lore Lore 3\n@@inject_replace Lore\nStory',
      '@@inject_lore Lore 0\n@@inject_prepend\nBefore',
      '@@inject_lore Lore 3\nUnmatched',
    ].entries()) {
      const row = mapLoreBookEntry(loreBookSchema.parse({
        key: i === 12 ? 'missing' : '', secondkey: '', comment: 'Lore ' + i, insertorder: i + 1, mode: 'normal',
        content, alwaysActive: i !== 12, selective: false,
      }), book.id, new Map(), 0, () => crypto.randomUUID(), i);
      mods.wbMod.createEntry(userId, book.id, row);
    }
    const character = mods.charMod.createCharacter(userId, {
      name: 'Aria', description: 'Base', extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    const chat = mods.chatMod.createChat(userId, { character_id: character.id });
    mods.chatMod.createMessage(chat.id, { is_user: true, name: 'Kai', content: 'Hi' }, userId);
    const { preset } = translateRisuPreset({
      promptTemplate: [
        { type: 'description', role2: 'user', innerFormat: '[{{position::title}}]{{slot}}' },
        { type: 'plain', role: 'system', text: 'Head' },
        { type: 'lorebook' },
        { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
        { type: 'postEverything' },
        { type: 'plain', role: 'user', text: 'Tail' },
      ],
      chainOfThought: true,
      promptSettings: { trimStartNewChat: true, postEndInnerFormat: 'Final {{user}}' },
    }, 'sections.risup', { owned: true });
    const saved = mods.presetMod.createPreset(userId, { ...preset, provider: 'openai' });
    const { messages } = await mods.assemblyMod.assemblePrompt({
      userId, chatId: chat.id, generationType: 'normal', presetOverride: saved, macroCommit: false,
    });
    // Depth lore carries an invisible place until the request interceptor runs.
    expect(messages.map((m: { role: string; content: string }) => [m.role, readLorePlace(m.content)?.content ?? m.content])).toEqual([
      ['system', '[Title]Second Aria\n\n[Title]Before First'],
      ['user', '[Title]Base'],
      ['assistant', '[Title]End'],
      ['system', '[Title]Traits\n\n[Title]Scene\n\nHead\n\nStory Aria'],
      ['user', 'Hi'],
      ['system', 'Depth Title'],
      ['system', expect.stringContaining('<instruction>')],
      ['user', 'Closing Title'],
      ['assistant', 'Last Title'],
      ['system', 'Final {{user}}'],
      ['user', 'Tail'],
    ]);
  });

  test('preserves squash opacity boundaries and evaluates owned preset regex on non-Risu cards', async () => {
    const mods = await loadLumiverseModules();
    const USER_ID = 'e2e-user-squash';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());

    wireLumiRealmIntoLumiverse(mods, USER_ID, { toggle_tag: '0' });

    const book = mods.wbMod.createWorldBook(USER_ID, { name: 'Native WI' });
    mods.wbMod.createEntry(USER_ID, book.id, {
      comment: 'NativeEntry',
      constant: true,
      position: 0,
      content: 'Native WI for {{user}}',
    });

    const character = mods.charMod.createCharacter(USER_ID, {
      name: 'Lyra',
      extensions: mods.charWbMod.setCharacterWorldBookIds({}, [book.id]),
    });
    mods.personaMod.createPersona(USER_ID, { name: 'Rowan', is_default: true });
    const chat = mods.chatMod.createChat(USER_ID, { character_id: character.id });
    mods.chatMod.createMessage(chat.id, { is_user: true, name: 'Rowan', content: 'Hello' }, USER_ID);

    mods.regexMod.createRegexScript(
      USER_ID,
      {
        name: 'Owned Preset Regex',
        find_regex: 'REPLACE_ME',
        replace_string: 'TAG={{getglobalvar::toggle_tag}}',
        flags: 'g',
        placement: ['world_info'],
        scope: 'global',
        target: ['prompt'],
        substitute_macros: 'after',
      },
      { extensionIdentifier: 'lumirealm' },
    );

    const { preset: translated } = translateRisuPreset({
      name: 'Squash & Regex Preset',
      customPromptTemplateToggle: 'tag=Tag=switch',
      promptTemplate: [
        { type: 'plain', role: 'system', name: 'S1', text: 'First\n\n\n{{slot}} REPLACE_ME' },
        { type: 'plain', role: 'system', name: 'S2', text: 'Second {{// keep literal}}' },
        { type: 'lorebook', name: 'WI' },
        { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
      ],
    }, 'squash.risup', { owned: true });

    const toggleBlock = translated.prompt_order!.find((b) => b.marker === 'category' && b.variables?.length)!;
    const promptVariables = structuredClone(translated.metadata!['promptVariables'] as Record<string, Record<string, unknown>>);
    promptVariables[toggleBlock.id]!['toggle_tag'] = 1;

    const savedPreset = mods.presetMod.createPreset(USER_ID, {
      name: translated.name,
      provider: 'openai',
      metadata: { ...translated.metadata, promptVariables },
      prompts: {
        promptBehavior: { emptySendNudge: '' },
        completionSettings: { squashSystemMessages: true },
      },
      prompt_order: translated.prompt_order as any,
    });

    const assembled = await mods.assemblyMod.assemblePrompt({
      userId: USER_ID,
      chatId: chat.id,
      generationType: 'normal',
      presetOverride: savedPreset,
      macroCommit: false,
      skipPromptRegex: false,
    });

    const contents = assembled.messages.map((m: { content: string }) => m.content);
    expect(contents).toEqual([
      'First\n\n\n{{slot}} TAG=1\n\nSecond {{// keep literal}}',
      'Native WI for Rowan',
      'Hello',
    ]);
  });

  test('propagates owned preset errors loudly through Lumiverse assemblePrompt', async () => {
    const mods = await loadLumiverseModules();
    const USER_ID = 'e2e-user-err';
    mods.dbMod.closeDatabase();
    const db = mods.dbMod.initDatabase(':memory:');
    db.run('PRAGMA foreign_keys = OFF');
    db.run(await Bun.file(join(LUMIVERSE_DIR, 'src', 'db', 'baseline.sql')).text());
    mods.macrosMod.initMacros();
    cleanups.push(() => mods.dbMod.closeDatabase());

    wireLumiRealmIntoLumiverse(mods, USER_ID, () => {
      throw new Error('forced owned preset failure');
    });

    const character = mods.charMod.createCharacter(USER_ID, { name: 'Aria' });
    const chat = mods.chatMod.createChat(USER_ID, { character_id: character.id });
    mods.chatMod.createMessage(chat.id, { is_user: true, name: 'User', content: 'Hi' }, USER_ID);

    const { preset: translated } = translateRisuPreset({
      name: 'Err Preset',
      promptTemplate: [
        { type: 'plain', role: 'system', name: 'Boom', text: 'Hello' },
        { type: 'chat' },
      ],
    }, 'err.risup', { owned: true });

    const savedPreset = mods.presetMod.createPreset(USER_ID, {
      name: translated.name,
      provider: 'openai',
      metadata: translated.metadata,
      prompts: { promptBehavior: { emptySendNudge: '' } },
      prompt_order: translated.prompt_order as any,
    });

    await expect(
      mods.assemblyMod.assemblePrompt({
        userId: USER_ID,
        chatId: chat.id,
        generationType: 'normal',
        presetOverride: savedPreset,
        macroCommit: false,
        skipPromptRegex: true,
      }),
    ).rejects.toThrow(/forced owned preset failure/);
  });
});
