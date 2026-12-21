import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createDisplayResolver } from '../helpers/snapshot-display.js';
import {
  clearDisplaySnapshot,
  setDisplaySnapshot,
  type DisplaySnapshot,
} from '../../src/display/snapshot.js';
import { setWasmoonEnabled } from '../helpers/wasmoon-mode.js';
import type { FeRegexScript } from '../../src/display/regex-apply.js';
import { createActivationPatternCache } from '../../src/display/activation-patterns.js';

function displayRule(overrides: Partial<FeRegexScript> = {}): FeRegexScript {
  return {
    id: 'rule', find_regex: 'TOKEN', replace_string: '{{char}}', flags: 'g',
    placement: ['ai_output'], substitute_macros: 'none', trim_strings: [],
    min_depth: null, max_depth: null, ...overrides,
  };
}


async function applyRules(scripts: readonly FeRegexScript[], content = 'TOKEN') {
  return createDisplayResolver().applyScripts({
    content, scripts: [...scripts],
    context: { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 },
  });
}

function snapshot(luaCode = ''): DisplaySnapshot {
  return {
    chatId: 'chat-1',
    characterId: 'char-1',
    userName: 'User',
    charName: 'Character',
    personaText: '',
    personaImage: '',
    personaImageId: null,
    chatAuthorsNote: null,
    character: {
      description: '',
      personality: '',
      scenario: '',
      exampleDialogue: '',
      mainPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      jailbreakPrompt: '',
      globalNote: '',
      authorsNote: '',
      firstMessage: '',
      alternateGreetings: [],
      selectedAlternateGreetingIndex: -1,
      additionalAssets: {},
      emotionImages: {},
      image: '',
      imageId: null,
    },
    chat: {
      messageCount: 3,
      lastMessage: 'last',
      lastUserMessage: 'user',
      lastCharMessage: 'last',
      lastMessageId: 2,
      messages: [
        { role: 'user', content: 'user', createdAt: 0 },
        { role: 'assistant', content: 'last', createdAt: 0 },
      ],
    },
    vars: { local: {}, global: {}, chat: {} },
    scriptstateDefaults: {},
    screenWidth: 1920,
    screenHeight: 1080,
    legacyMediaFindings: false,
    modulesByNamespace: {},
    lorebook: [],
    hasEditDisplayLua: luaCode.length > 0,
    hasEditAtActions: false,
    luaTriggers: luaCode.length > 0
      ? [{ source: { type: 'manual', comment: '', conditions: [], effect: [{ type: 'triggerlua' }] }, luaCode }]
      : [],
    messagesHost: [],
    lorebookHost: [],
    atActions: [],
    compiledLibraries: [],
  };
}

function paginatedSnapshot(luaCode = ''): DisplaySnapshot {
  const base = snapshot(luaCode);
  const messages = Array.from({ length: 32 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
    content: `message ${index + 1}`,
    createdAt: index + 1,
  }));
  return {
    ...base,
    chat: {
      messageCount: 33,
      lastMessage: 'message 32',
      lastUserMessage: 'message 31',
      lastCharMessage: 'message 32',
      lastMessageId: 32,
      messages,
    },
    messagesHost: [
      { id: 'greeting', role: 'assistant', content: 'Greeting' },
      ...messages.map((message, index) => ({
        id: `message-${index + 1}`,
        role: message.role,
        content: message.content,
      })),
    ],
  };
}

afterEach(() => {
  clearDisplaySnapshot('chat-1');
  setWasmoonEnabled(true);
});

describe('frontend display resolver message context', () => {
  test('native replacements retain recursive identity expansion', async () => {
    setDisplaySnapshot({ ...snapshot(), charName: '{{user}}' });
    expect((await applyRules([displayRule({ scope: 'global', substitute_macros: 'escaped' })]))?.content).toBe('User');
  });
  test('selected native rules use captured preset variables while character CBS retains its snapshot', async () => {
    const snap = { ...snapshot(), vars: { local: { mode: 'CHARACTER' }, global: {}, chat: {} } }; setDisplaySnapshot(snap);
    const resolver = createDisplayResolver();
    const scripts = [
      displayRule({ id: 'native', scope: 'global', replace_string: '<outer>{{var::mode}}</outer>', substitute_macros: 'escaped' }),
      displayRule({ id: 'inner', scope: 'global', find_regex: '(?<=<outer>)([AB])(?=</outer>)', replace_string: '<inner>$1</inner>' }),
      displayRule({ id: 'character', scope: 'character', find_regex: '</outer>$', replace_string: '</outer>:{{getvar::mode}}', metadata: { _risu: { phase: 'editdisplay' } } }),
    ];
    for (const mode of ['A', 'B', 'A']) {
      const context = { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0,
        presetRegexIds: ['native', 'inner'], presetContext: { preset_id: 'preset-1', variables: { local: { mode }, global: {}, chat: {} } } };
      expect((await resolver.resolveBody({ content: '{{getvar::mode}}', context }))?.content).toBe('CHARACTER');
      expect((await resolver.applyScripts({ content: 'TOKEN', scripts, context }))?.content).toBe(`<outer><inner>${mode}</inner></outer>:CHARACTER`);
      expect((await resolver.resolveTemplates({ context, templates: { 'replace:native': '{{var::mode}}', 'replace:character': '{{getvar::mode}}' } }))?.resolved)
        .toEqual({ 'replace:native': mode, 'replace:character': 'CHARACTER' });
    }
    expect(snap.vars.local.mode).toBe('CHARACTER');
  });

  test('captured native writes flow through one ordered chain without leaking into another swipe', async () => {
    setDisplaySnapshot(snapshot()); const resolver = createDisplayResolver();
    const scripts = [displayRule({ id: 'first', replace_string: '{{incvar::n}}', substitute_macros: 'escaped' }),
      displayRule({ id: 'second', find_regex: '^3$', replace_string: '{{getvar::n}}', substitute_macros: 'escaped' })];
    const context = { chatId: 'chat-1', isUser: false, depth: 0, presetRegexIds: ['first', 'second'],
      presetContext: { preset_id: 'preset-1', variables: { local: { n: '2' } } } };
    for (let i = 0; i < 2; i++) expect((await resolver.applyScripts({ content: 'TOKEN', scripts, context }))?.content).toBe('3');
    expect(context.presetContext.variables.local.n).toBe('2');
  });
  test('keeps frontend results authoritative', async () => {
    setDisplaySnapshot(snapshot());
    const fetch = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected backend comparison'));
    try {
      const resolver = createDisplayResolver();
      const context = { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 };
      expect(await resolver.resolveBody({ content: 'Hello {{char}}', context })).toMatchObject({ content: 'Hello Character' });
      expect(await resolver.resolveTemplates({ templates: { name: '{{char}}' }, context })).toMatchObject({ resolved: { name: 'Character' } });
      expect(await resolver.applyScripts({ content: 'TOKEN', scripts: [displayRule({ replace_string: 'result' })], context })).toMatchObject({ content: 'result' });
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  test('Lua display hooks cannot emit saved-message edits but retain variable writeback', async () => {
    setWasmoonEnabled(false);
    setDisplaySnapshot(paginatedSnapshot(`
      listenEdit('editDisplay', function(id, value)
        setChat(id, 0, 'changed')
        setChatVar(id, 'display_flag', 'yes')
        return getChatData(id, 0)
      end)
    `));
    const effects: unknown[] = [];
    const writes: unknown[] = [];
    const result = await createDisplayResolver(
      (_chatId, values) => { writes.push(values); },
      effect => { effects.push(effect); },
    ).resolveBody({
      content: 'Input',
      context: { chatId: 'chat-1', characterId: 'char-1', messageIndex: 32, role: 'assistant', isUser: false, depth: 0 },
    });
    expect(result?.content).toBe('message 1');
    expect(effects).toEqual([]);
    expect(writes).toEqual([{ display_flag: 'yes' }]);
  });

  test.each(['none', 'escaped'] as const)('Risu %s rules parse moved panel macros even without a match', async (mode) => {
    const moved = displayRule({
      id: 'panel', replace_string: '<div class="panel {{getvar::panel_open}}">Settings</div>',
      metadata: { _risu: { phase: 'editdisplay' }, match_actions: ['move_bottom'] },
    });
    const following = displayRule({
      id: 'ordinary', find_regex: 'ABSENT', replace_string: 'unused', substitute_macros: mode,
      metadata: { _risu: { phase: 'editdisplay' } },
    });
    for (const state of ['', 'opened', '']) {
      setDisplaySnapshot({ ...snapshot(), vars: { local: { panel_open: state }, global: {}, chat: {} } });
      const result = await applyRules([moved, following]);
      expect(result?.content).toBe(`\n<div class="panel ${state}">Settings</div>`);
      expect(result?.touchedVars).toContain('local:panel_open');
    }
  });

  test('native nonmatching rules do not parse macros left by a moved Risu fragment', async () => {
    setDisplaySnapshot(snapshot());
    const result = await applyRules([
      displayRule({
        id: 'panel', replace_string: '<div>{{char}}</div>',
        metadata: { _risu: { phase: 'editdisplay' }, match_actions: ['move_bottom'] },
      }),
      displayRule({ id: 'native', find_regex: 'ABSENT', replace_string: 'unused' }),
    ]);
    expect(result?.content).toBe('\n<div>{{char}}</div>');
  });

  test('global native after rules run before character panels despite overlapping UI sort orders', async () => {
    const scripts = [
      displayRule({
        id: 'panel', scope: 'character',
        replace_string: '<div class="panel {{getvar::panel_open}}">Settings</div>',
        metadata: { _risu: { phase: 'editdisplay' }, match_actions: ['move_bottom'] },
      }),
      displayRule({ id: 'preset', scope: 'global', preset_id: 'preset', find_regex: 'ABSENT', substitute_macros: 'after' }),
      displayRule({ id: 'ordinary', scope: 'character', find_regex: 'ABSENT', metadata: { _risu: { phase: 'editdisplay' } } }),
      displayRule({ id: 'chat', scope: 'chat', find_regex: 'Settings', replace_string: 'Chat settings' }),
    ];
    for (const state of ['', 'opened', '']) {
      setDisplaySnapshot({ ...snapshot(), vars: { local: { panel_open: state }, chat: {}, global: {} } });
      expect((await applyRules(scripts))?.content).toBe(`\n<div class="panel ${state}">Chat settings</div>`);
    }
    expect(scripts.map(script => script.id)).toEqual(['panel', 'preset', 'ordinary', 'chat']);
  });

  test.each(['none', 'after', 'escaped'] as const)('flagged Risu %s rules require a match before parsing moved macros', async (mode) => {
    setDisplaySnapshot(snapshot());
    const moved = displayRule({
      id: 'panel', replace_string: '{{char}}',
      metadata: { _risu: { phase: 'editdisplay' }, match_actions: ['move_bottom'] },
    });
    const flagged = displayRule({
      id: 'flagged', find_regex: 'ABSENT', substitute_macros: mode,
      metadata: { _risu: { phase: 'editdisplay', has_meta: true, flag_actions: ['no_end_nl'] } },
    });
    expect((await applyRules([moved, flagged]))?.content).toBe('\n{{char}}');
    expect((await applyRules([moved, { ...flagged, find_regex: '$', replace_string: '!' }]))?.content).toBe('\nCharacter!');
  });

  test.each([
    'Narration with **bold** and *italics*.',
    '```html\n</div>\n```',
    '<div class="scene"><section>Unfinished',
    '</div><p>After a stray close</p>',
    '<style>.panel { color: red }</style><div class="panel">Panel</div>',
    '<input id="toggle" type="checkbox"><label for="toggle">Open</label><div>Panel</div>',
  ])('returns display output verbatim for host rendering: %s', async (html) => {
    setDisplaySnapshot(snapshot());
    expect((await applyRules([displayRule({ replace_string: html })]))?.content).toBe(html);
  });

  test('assembles Risu regex fragments without adding render boundaries', async () => {
    setDisplaySnapshot(snapshot());
    const metadata = { _risu: { origin: 'module' } };
    const result = await applyRules([
      displayRule({ find_regex: 'OPEN', replace_string: '<div class="scene">', metadata }),
      displayRule({ find_regex: 'LINE', replace_string: '<p>{{char}}</p>', metadata }),
      displayRule({ find_regex: 'CLOSE', replace_string: '</div>', metadata }),
    ], 'OPENLINECLOSE');
    expect(result?.content).toBe('<div class="scene"><p>Character</p></div>');
  });

  test('missing native activation input rejects only its rule and recovers after a persisted update', async () => {
    setDisplaySnapshot(snapshot());
    let value: string | undefined;
    const cache = createActivationPatternCache(async (_preset, patterns) => patterns.map(source => value
      ? { source, resolved: value } : { source, error: 'Missing activation input' }));
    const resolver = createDisplayResolver(undefined, undefined, cache);
    const args = {
      content: 'TOKEN', context: { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 },
      scripts: [displayRule({ id: 'native', preset_id: 'preset', find_regex: '{{getchatvar::mode}}', replace_string: 'NATIVE',
        metadata: { prompt_activation: { source: 'ai_output', lifetime: 'latest', mappings: [
          { capture: '0', value: 'TOKEN', enabled: true, block_ids: ['block'] },
        ] } } }),
      displayRule({ id: 'risu', metadata: { _risu: { origin: 'module' } }, replace_string: '{{char}}' })],
    };
    const missing = await resolver.applyScripts(args);
    expect(missing?.content).toBe('Character');
    expect(missing?.touchedVars).toContain('chat:mode');
    value = 'TOKEN';
    cache.invalidate('chat-1', ['local:mode']);
    expect((await resolver.applyScripts(args))?.content).toBe('NATIVE');
  });

  test('native activation finds use prepared literal patterns in every macro mode', async () => {
    setDisplaySnapshot({ ...snapshot(), charName: 'A.B' });
    let receive: (message: unknown) => void = () => {};
    let requests = 0;
    const { setupHostServices } = await import('../../src/host-services/client.js');
    const stop = setupHostServices({
      onBackendMessage(handler) { receive = handler; return () => {}; },
      sendToBackend(raw) {
      requests++;
      const request = raw as { requestId: string; operation: string; input: { patterns: string[]; content?: unknown } };
      expect(request.operation).toBe('activation.prepare');
      const body = request.input;
      expect(body.patterns).toEqual(['^{{char}}$']);
      expect(body.content).toBeUndefined();
      receive({ type: 'host_service_reply', requestId: request.requestId, ok: true, value: { patterns: [{ source: '^{{char}}$', resolved: '^(?:A\\.B)$' }] } });
      },
    });
    try {
      const resolver = createDisplayResolver();
      for (const mode of ['none', 'find', 'escaped', 'raw', 'after'] as const) {
        const scripts = [displayRule({ preset_id: 'preset', find_regex: '^{{char}}$', replace_string: 'MATCH', substitute_macros: mode,
          metadata: { prompt_activation: { source: 'ai_output', lifetime: 'latest', mappings: [
            { capture: '0', value: 'A.B', enabled: true, block_ids: ['block'] },
          ] } },
        })];
        for (const content of ['A.B', 'AXB']) {
          const result = await resolver.applyScripts({ content, scripts,
            context: { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 },
          });
          expect(result?.content).toBe(content === 'A.B' ? 'MATCH' : 'AXB');
        }
      }
      expect(requests).toBe(1);
    } finally { stop(); }
  });

  test('native local variables start empty instead of reading persisted Risu state', async () => {
    const base = snapshot();
    setDisplaySnapshot({ ...base, vars: { local: { route: 'CHAT' }, global: { route: 'GLOBAL' }, chat: {} }, scriptstateDefaults: { fallback: 'DEFAULT' } });
    for (const mode of ['raw', 'after', 'escaped'] as const) {
      const result = await applyRules([displayRule({ substitute_macros: mode,
        replace_string: '{{getvar::route}}|{{getchatvar::route}}|{{getgvar::route}}|{{getvar::fallback}}',
      })]);
      expect(result?.content).toBe('|CHAT|GLOBAL|');
      expect(result?.touchedVars).toContain('local:route');
      expect(result?.touchedVars).toContain('global:route');
    }
  });

  test('null snapshot values use Risu defaults while native rules retain present keys', async () => {
    const base = snapshot();
    setDisplaySnapshot({ ...base, vars: { local: { missing: null, empty: '', literal: 'null' }, global: { missing: null }, chat: {} }, scriptstateDefaults: { missing: 'DEFAULT', empty: 'DEFAULT', literal: 'DEFAULT' } });
    expect((await applyRules([displayRule({ substitute_macros: 'raw', metadata: { _risu: {} },
      replace_string: '{{getvar::missing}}|{{getvar::empty}}|{{getvar::literal}}|{{getglobalvar::missing}}',
    })]))?.content).toBe('DEFAULT||null|null');
    expect((await applyRules([displayRule({ substitute_macros: 'raw',
      replace_string: '{{getchatvar::missing}}|{{haschatvar::missing}}|{{getgvar::missing}}|{{hasgvar::missing}}',
    })]))?.content).toBe('null|true|null|true');
  });

  test('frontend Lua reads null through defaults without rewriting it during an unrelated save', async () => {
    setWasmoonEnabled(false);
    const base = snapshot(`
      listenEdit("editDisplay", function(triggerId, data)
        setChatVar(triggerId, "changed", "yes")
        return getChatVar(triggerId, "missing") .. "|" .. getGlobalVar(triggerId, "missing")
      end)
    `);
    setDisplaySnapshot({ ...base, vars: { local: { missing: null }, global: { missing: null }, chat: {} }, scriptstateDefaults: { missing: 'DEFAULT' } });
    const writes: unknown[] = [];
    const result = await createDisplayResolver((_chatId, vars) => { writes.push(vars); }).resolveBody({
      content: 'text', context: { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 },
    });
    expect(result?.content).toBe('DEFAULT|null');
    expect(writes).toEqual([{ changed: 'yes' }]);
  });

  test('native scratch writes survive rules and matches without leaking into Risu or later renders', async () => {
    const base = snapshot();
    setDisplaySnapshot({ ...base, vars: { local: { n: '40' }, global: {}, chat: {} } });
    const rules = [
      displayRule({ find_regex: '^', replace_string: '{{setvar::n::1}}', substitute_macros: 'raw' }),
      displayRule({ find_regex: 'x', replace_string: '{{incvar::n}}', substitute_macros: 'raw' }),
      displayRule({ find_regex: '$', replace_string: '|{{getvar::n}}', substitute_macros: 'raw', metadata: { _risu: {} } }),
    ];
    expect((await applyRules(rules, 'xx'))?.content).toBe('23|40');
    expect((await applyRules(rules, 'xx'))?.content).toBe('23|40');
  });

  test('native find macros and captured replacements share their own variable state', async () => {
    setDisplaySnapshot(snapshot());
    const result = await applyRules([
      displayRule({ find_regex: '^', replace_string: '{{setvar::pattern::(TOKEN)}}', substitute_macros: 'raw' }),
      displayRule({ find_regex: '{{getvar::pattern}}', replace_string: '{{setvar::value::$1}}{{getvar::value}}!', substitute_macros: 'raw' }),
    ]);
    expect(result?.content).toBe('TOKEN!');
  });

  test('native persisted-variable reads track refreshes without persisting display writes', async () => {
    const base = snapshot();
    const rules = [displayRule({ substitute_macros: 'after', replace_string:
      '{{getchatvar::route}}|{{setchatvar::route::DISPLAY}}{{getchatvar::route}}',
    })];
    for (const route of ['before', 'after']) {
      setDisplaySnapshot({ ...base, vars: { local: { route }, global: {}, chat: {} } });
      const result = await applyRules(rules);
      expect(result?.content).toBe(`${route}|DISPLAY`);
      expect(result?.touchedVars).toContain('local:route');
      expect(result?.touchedVars).toContain('chat:route');
      expect((await applyRules([displayRule({ substitute_macros: 'raw', replace_string: '{{getchatvar::route}}' })]))?.content).toBe(route);
    }
  });

  for (const mode of ['none', 'find', 'escaped'] as const) {
    test(`native ${mode} rules do not add a Risu parse of the resulting body`, async () => {
      setDisplaySnapshot(snapshot());
      const result = await applyRules([displayRule({ substitute_macros: mode })], 'TOKEN|{{user}}');
      expect(result?.content).toBe(mode === 'escaped' ? 'Character|{{user}}' : '{{char}}|{{user}}');
    });
  }

  for (const origin of ['character', 'module']) {
    test(`Risu ${origin} rules retain processScriptFull post-replacement parsing`, async () => {
      setDisplaySnapshot(snapshot());
      expect((await applyRules([displayRule({ metadata: { _risu: { origin } } })]))?.content).toBe('Character');
    });
  }

  test('interleaved native and Risu rows retain their order and shared text', async () => {
    setDisplaySnapshot(snapshot());
    expect((await applyRules([
      displayRule(),
      displayRule({ find_regex: '\\{\\{char\\}\\}', replace_string: '{{user}}', metadata: { _risu: {} } }),
      displayRule({ find_regex: 'User', replace_string: '{{char}}' }),
    ]))?.content).toBe('{{char}}');
    expect((await applyRules([
      displayRule(),
      displayRule({ find_regex: '$', replace_string: '!', metadata: { _risu: {} } }),
    ]))?.content).toBe('Character!');
  });

  test('malformed provenance does not enable Risu parsing', async () => {
    setDisplaySnapshot(snapshot());
    for (const value of [null, false, 'module', []]) {
      expect((await applyRules([displayRule({ metadata: { _risu: value } })]))?.content).toBe('{{char}}');
    }
  });

  test('attaches native action payloads to each display match without resolving action macros', async () => {
    setDisplaySnapshot(snapshot());
    const result = await createDisplayResolver().applyScripts({
      content: '<choice>Left</choice> <choice align="good">Right</choice>',
      context: { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 },
      scripts: [{
        id: 'choices', find_regex: '<choice(?: align="(?<align>[^"]+)")?>(?<label>[^<]+)</choice>',
        replace_string: '<button data-align="$<align>" data-regex-action="pick">$<label></button>',
        flags: 'g', placement: ['ai_output'], substitute_macros: 'after',
        trim_strings: [], min_depth: null, max_depth: null,
        actions: [{
          id: 'pick', type: 'send', multi_select: false, cost: '1', limit: '3',
          title: 'Choose $<label>', subtitle: '', content: 'My choice: $<label>. {{char}}',
        }],
      }],
    });
    const payloads = [...(result?.content ?? '').matchAll(/data-lumiverse-regex-action="([^"]+)"/g)]
      .map((match) => JSON.parse(decodeURIComponent(match[1]!)));
    expect(payloads).toEqual([
      {
        id: 'pick', type: 'send', multi_select: false, cost: 1, limit: 0,
        title: 'Choose Left', subtitle: '', content: 'My choice: Left. {{char}}',
        scriptId: 'choices', instanceId: 'choices:0:21',
      },
      {
        id: 'pick', type: 'send', multi_select: false, cost: 1, limit: 0,
        title: 'Choose Right', subtitle: '', content: 'My choice: Right. {{char}}',
        scriptId: 'choices', instanceId: 'choices:22:57',
      },
    ]);
    expect(result?.content).toContain('data-align=""');
    expect(result?.content).toContain('data-align="good"');
  });

  test('expands the message before Lua and expands macros emitted by the hook afterward', async () => {
    setWasmoonEnabled(false);
    setDisplaySnapshot(snapshot(`
      listenEdit("editDisplay", function(triggerId, data)
        if data == "{{user}}" then
          return data .. "|raw"
        end
        return data .. "|parsed|{{char}}"
      end)
    `));

    const result = await createDisplayResolver().resolveBody({
      content: '{{user}}',
      context: {
        chatId: 'chat-1',
        characterId: 'char-1',
        isUser: false,
        depth: 0,
        messageId: 'message-2',
        messageIndex: 2,
        role: 'assistant',
      },
    });

    expect(result?.content).toBe('User|parsed|Character');
  });

  test.each([-1, 15, 31])('uses the full snapshot index before hooks while preserving raw message %s', async (index) => {
    setWasmoonEnabled(false);
    const content = '{{chatindex}}|{{getvar::panel}}';
    const base = paginatedSnapshot(`
      listenEdit("editDisplay", function(id, data, meta)
        local row = getChat(id, meta.index)
        local raw = meta.index == -1 or row.data == "${content}"
        return (data == "${index}|open" and "parsed" or "raw") .. ":" .. meta.index .. ":" .. tostring(raw)
      end)
    `);
    const messageId = index === -1 ? 'greeting' : `message-${index + 1}`;
    const snap = { ...base, vars: { ...base.vars, local: { panel: 'open' } } };
    setDisplaySnapshot(snap);
    const stored = structuredClone(snap.messagesHost);
    const result = await createDisplayResolver().resolveBody({ content, context: {
      chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 31 - index,
      messageId, messageIndex: 0, role: 'assistant',
    } });
    expect(result?.content).toBe(`parsed:${index}:true`);
    expect(result?.touchedVars).toContain('local:panel');
    expect(snap.messagesHost).toEqual(stored);
  });

  test('records initial reads even when Lua consumes their text, without fetching or persisting', async () => {
    setWasmoonEnabled(false);
    const network = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network request'));
    try {
      const base = snapshot(`listenEdit("editDisplay", function(id, data)
        return data == "open" and "visible" or "hidden"
      end)`);
      const writes: unknown[] = [];
      const resolver = createDisplayResolver((_chatId, vars) => { writes.push(vars); });
      const args = { content: '{{setvar::panel::wrong}}{{getvar::panel}}', context: {
        chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0,
      } };
      for (const [value, expected] of [['open', 'visible'], ['closed', 'hidden']] as const) {
        const snap = { ...base, vars: { ...base.vars, local: { panel: value } } };
        setDisplaySnapshot(snap);
        const result = await resolver.resolveBody(args);
        expect(result?.content).toBe(expected);
        expect(result?.touchedVars).toContain('local:panel');
        expect(result?.cacheable).toBe(true);
        expect(snap.vars.local.panel).toBe(value);
      }
      expect(writes).toEqual([]);
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });

  test('runs caller parsing, Lua, structured display triggers, then native regex in order', async () => {
    setWasmoonEnabled(false);
    const base = snapshot(`listenEdit("editDisplay", function(id, data)
      return data == "User" and "from Lua" or "unexpanded"
    end)`);
    setDisplaySnapshot({ ...base, luaTriggers: [...base.luaTriggers, { luaCode: '', source: {
      type: 'display', comment: '', conditions: [], effect: [
        { type: 'v2GetDisplayState', outputVar: 'body' },
        { type: 'v2RegexTest', value: 'body', valueType: 'var', regex: '^from Lua$', regexType: 'value', flags: '', flagsType: 'value', outputVar: 'matched' },
        { type: 'v2SetDisplayState', value: 'matched', valueType: 'var' },
      ],
    } }] });
    const resolver = createDisplayResolver();
    const context = { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 };
    const body = await resolver.resolveBody({ content: '{{user}}', context });
    expect(body?.content).toBe('1');
    const result = await resolver.applyScripts({ content: body!.content, context, scripts: [
      displayRule({ find_regex: '^1$', replace_string: '{{user}}', substitute_macros: 'none' }),
    ] });
    expect(result?.content).toBe('{{user}}');
  });

  test.each([
    ['{{getvar::indirect}}', '{{user}}'],
    ['{{getvar::{{getvar::key}}}}', '{{user}}'],
    ['{{#pure}}{{user}}{{/pure}}', '{{user}}'],
  ])('preserves one caller parse before hooks for %s', async (content, expected) => {
    setWasmoonEnabled(false);
    const base = snapshot(`listenEdit("editDisplay", function(id, data)
      return data == "${expected}" and "one pass" or "wrong input"
    end)`);
    setDisplaySnapshot({ ...base, vars: { ...base.vars, local: { key: 'indirect', indirect: '{{user}}' } } });
    const result = await createDisplayResolver().resolveBody({ content, context: {
      chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0,
    } });
    expect(result?.content).toBe('one pass');
  });

  test.each([
    ['{{img::portrait}}', true],
    ['{{getvar::asset}}', true],
    ['{{#pure}}{{img::portrait}}{{/pure}}', true],
    ['{{img:portrait}}', false],
    ['{{inlay::portrait}}', false],
  ])('resolves the caller asset stage before hooks for %s', async (content, imageExpected) => {
    setWasmoonEnabled(false);
    const base = snapshot(`listenEdit("editDisplay", function(id, data)
      return string.find(data, '<img src="/api/v1/images/portrait"', 1, true) and "image" or "literal"
    end)`);
    setDisplaySnapshot({ ...base,
      character: { ...base.character, additionalAssets: { portrait: { imageIds: ['portrait'] } } },
      vars: { ...base.vars, local: { asset: '{{img::portrait}}' } },
    });
    const result = await createDisplayResolver().resolveBody({ content, context: {
      chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0,
    } });
    expect(result?.content).toBe(imageExpected ? 'image' : 'literal');
  });

  test('retains initial message dependencies and randomness when a hook replaces the body', async () => {
    setWasmoonEnabled(false);
    setDisplaySnapshot(snapshot('listenEdit("editDisplay", function() return "fixed" end)'));
    const resolver = createDisplayResolver();
    const context = { chatId: 'chat-1', characterId: 'char-1', isUser: false, depth: 0 };
    const message = await resolver.resolveBody({ content: '{{lastmessage}}', context });
    expect(message?.content).toBe('fixed');
    expect(message?.touchedVars).toContain('__msg__');
    expect(message?.cacheable).toBe(true);
    const random = await resolver.resolveBody({ content: '{{random::a::b}}', context });
    expect(random?.content).toBe('fixed');
    expect(random?.cacheable).toBe(false);
  });

  test('preloads frontend Lua global variables from the global scope', async () => {
    setWasmoonEnabled(false);
    const base = snapshot(`
      listenEdit("editDisplay", function(triggerId, data)
        return data .. "|" .. getGlobalVar(triggerId, "same")
      end)
    `);
    setDisplaySnapshot({
      ...base,
      vars: {
        ...base.vars,
        local: { same: 'local' },
        global: { same: 'global' },
      },
    });

    const result = await createDisplayResolver().resolveBody({
      content: 'value',
      context: {
        chatId: 'chat-1',
        characterId: 'char-1',
        isUser: false,
        depth: 0,
        messageId: 'message-2',
        messageIndex: 2,
        role: 'assistant',
      },
    });

    expect(result?.content).toBe('value|global');
  });

  test('resolves find macros from the exact message, not chat-wide pre-resolution', async () => {
    setDisplaySnapshot(snapshot());
    const result = await createDisplayResolver().applyScripts({
      content: 'char',
      scripts: [{
        id: 'rule',
        find_regex: '{{role}}',
        replace_string: 'matched',
        flags: 'g',
        placement: ['ai_output'],
        substitute_macros: 'escaped',
        trim_strings: [],
        min_depth: null,
        max_depth: null,
        disabled: false,
      }],
      context: {
        chatId: 'chat-1',
        characterId: 'char-1',
        isUser: false,
        depth: 0,
        messageId: 'message-2',
        messageIndex: 2,
        role: 'assistant',
        dynamicMacros: { chat_index: '2' },
      },
      resolvedFindPatterns: { rule: 'null' },
    });

    expect(result?.content).toBe('matched');
  });

  test('resolves replacement macros from the exact message, not chat-wide pre-resolution', async () => {
    setDisplaySnapshot(snapshot());
    const result = await createDisplayResolver().applyScripts({
      content: 'x',
      scripts: [{
        id: 'rule',
        find_regex: 'x',
        replace_string: '{{role}}:{{chat_index}}',
        flags: 'g',
        placement: ['ai_output'],
        substitute_macros: 'escaped',
        trim_strings: [],
        min_depth: null,
        max_depth: null,
        disabled: false,
      }],
      context: {
        chatId: 'chat-1',
        characterId: 'char-1',
        isUser: false,
        depth: 0,
        messageId: 'message-2',
        messageIndex: 2,
        role: 'assistant',
        dynamicMacros: { chat_index: '2' },
      },
      resolvedReplacements: { rule: 'null:-1' },
    });

    expect(result?.content).toBe('char:1');
  });

  test('keeps chat_index absolute when the host index is relative to a paginated tail', async () => {
    setDisplaySnapshot(paginatedSnapshot());
    const result = await createDisplayResolver().applyScripts({
      content: 'x',
      scripts: [{
        id: 'rule',
        find_regex: 'x',
        replace_string: '{{chat_index}}|{{lastmessageid}}',
        flags: 'g',
        placement: ['ai_output'],
        substitute_macros: 'after',
        trim_strings: [],
        min_depth: null,
        max_depth: null,
        disabled: false,
      }],
      context: {
        chatId: 'chat-1',
        characterId: 'char-1',
        isUser: false,
        depth: 0,
        messageId: 'message-32',
        messageIndex: 24,
        role: 'assistant',
        dynamicMacros: { chat_index: '24' },
      },
    });

    expect(result?.content).toBe('31|31');
  });

  test('applies native carry-forward replacement while preserving raw-match opt-out', async () => {
    const base = snapshot();
    setDisplaySnapshot({
      ...base,
      messagesHost: [
        { id: 'greeting', role: 'assistant', content: 'hello' },
        { id: 'message-1', role: 'assistant', content: 'old <status>ready</status>' },
        { id: 'message-2', role: 'assistant', content: 'new' },
      ],
    });
    const context = {
      chatId: 'chat-1',
      characterId: 'char-1',
      isUser: false,
      depth: 0,
      messageId: 'message-2',
      messageIndex: 2,
      role: 'assistant',
    } as const;
    const baseScript = {
      id: 'rule',
      find_regex: '<status>([^<]+)</status>',
      replace_string: '<strong>$1</strong>',
      flags: 'g',
      placement: ['ai_output'],
      substitute_macros: 'none' as const,
      trim_strings: [],
      min_depth: null,
      max_depth: null,
      disabled: false,
    };

    const replaced = await createDisplayResolver().applyScripts({
      content: 'new',
      scripts: [{
        ...baseScript,
        metadata: {
          match_actions: ['repeat_back'],
          repeat_position: 'end_nl',
        },
      }],
      context,
    });
    expect(replaced?.content).toBe('new\n<strong>ready</strong>');

    const raw = await createDisplayResolver().applyScripts({
      content: 'new',
      scripts: [{
        ...baseScript,
        metadata: {
          match_actions: ['repeat_back'],
          repeat_position: 'end_nl',
          repeat_raw_match: true,
        },
      }],
      context,
    });
    expect(raw?.content).toBe('new\n<status>ready</status>');
  });

  test('finds carry-forward history when the host index is relative to a paginated tail', async () => {
    const base = paginatedSnapshot();
    const messagesHost = base.messagesHost.map((message) =>
      message.id === 'message-30'
        ? { ...message, content: 'old <status>ready</status>' }
        : message
    );
    setDisplaySnapshot({ ...base, messagesHost });

    const result = await createDisplayResolver().applyScripts({
      content: 'new',
      scripts: [{
        id: 'rule',
        find_regex: '<status>([^<]+)</status>',
        replace_string: '<strong>$1</strong>',
        flags: 'g',
        placement: ['ai_output'],
        substitute_macros: 'none',
        trim_strings: [],
        min_depth: null,
        max_depth: null,
        disabled: false,
        metadata: {
          match_actions: ['repeat_back'],
          repeat_position: 'end_nl',
        },
      }],
      context: {
        chatId: 'chat-1',
        characterId: 'char-1',
        isUser: false,
        depth: 0,
        messageIndex: 24,
        role: 'assistant',
      },
    });

    expect(result?.content).toBe('new\n<strong>ready</strong>');
  });

  test('runs a module expression action only in its exact live host slot', async () => {
    const base = snapshot();
    setDisplaySnapshot({
      ...base,
      character: {
        ...base.character,
        emotionImages: { Joy: { imageIds: ['joy-image'] } },
      },
      atActions: [{
        action: 'emo',
        directAction: 'emo',
        findRegex: 'old',
        flag: 'g',
        out: '@@emo Old',
        phase: 'editdisplay',
        order: 0,
        sourceIndex: 0,
        sourceRowIndex: 0,
        sourceOrigin: 'module:module-a',
        liveScriptId: 'row-a',
      }],
    });
    const effects: unknown[] = [];
    const resolver = createDisplayResolver(
      undefined,
      (effect) => { effects.push(effect); },
    );
    const context = {
      chatId: 'chat-1',
      characterId: 'char-1',
      isUser: false,
      depth: 0,
      messageId: 'message-2',
      messageIndex: 2,
      role: 'assistant',
    } as const;

    await resolver.resolveBody({ content: 'happy', context });
    expect(effects).toEqual([]);

    await resolver.applyScripts({
      content: 'happy',
      scripts: [{
        id: 'row-a',
        find_regex: 'happy',
        replace_string: '@@emo Joy',
        flags: 'g',
        placement: ['ai_output'],
        substitute_macros: 'none',
        trim_strings: [],
        min_depth: null,
        max_depth: null,
        disabled: false,
        metadata: {
          _risu: {
            module_id: 'module-a',
            phase: 'editdisplay',
            source_index: 0,
            source_row_index: 0,
          },
        },
      }],
      context,
    });

    expect(effects).toEqual([{
      kind: 'set-expression',
      chatId: 'chat-1',
      characterId: 'char-1',
      label: 'Joy',
      imageId: 'joy-image',
    }]);
  });

  test('persists module inject through a frontend effect without a worker call', async () => {
    const base = snapshot();
    setDisplaySnapshot({
      ...base,
      messagesHost: [
        { id: 'greeting', role: 'assistant', content: 'hello' },
        { id: 'message-1', role: 'assistant', content: 'raw' },
      ],
      atActions: [{
        action: 'inject',
        directAction: 'inject',
        findRegex: 'old',
        flag: 'g',
        out: '@@inject',
        phase: 'editdisplay',
        order: 0,
        sourceIndex: 0,
        sourceRowIndex: 0,
        sourceOrigin: 'module:module-a',
        liveScriptId: 'row-a',
      }],
    });
    const effects: unknown[] = [];
    const result = await createDisplayResolver(
      undefined,
      (effect) => { effects.push(effect); },
    ).applyScripts({
      content: 'STATE visible',
      scripts: [{
        id: 'row-a',
        find_regex: 'STATE ',
        replace_string: '@@inject',
        flags: 'g',
        placement: ['ai_output'],
        substitute_macros: 'none',
        trim_strings: [],
        min_depth: null,
        max_depth: null,
        disabled: false,
        metadata: {
          _risu: {
            module_id: 'module-a',
            phase: 'editdisplay',
            source_index: 0,
            source_row_index: 0,
          },
        },
      }],
      context: {
        chatId: 'chat-1',
        characterId: 'char-1',
        isUser: false,
        depth: 0,
        messageId: 'message-1',
        messageIndex: 1,
        role: 'assistant',
      },
    });

    expect(result?.content).toBe('visible');
    expect(effects).toEqual([{
      kind: 'edit-message',
      chatId: 'chat-1',
      messageId: 'message-1',
      content: 'STATE visible',
    }]);
    expect(result?.cacheable).toBe(false);
  });
});

test.each([false, true])('removes complete CSS imports only after display scripts (with scripts: %s)', async (withScripts) => {
  setDisplaySnapshot(snapshot());
  const css = `@import url('https://fonts.example.test/css?wght=400;700&display=swap');\n.panel * { margin: 0; padding: 0; }`;
  const html = `<style>${css}</style><div class="panel"><img src="/image"></div>`;
  const result = await applyRules(withScripts ? [displayRule({ replace_string: html })] : [], withScripts ? 'TOKEN' : html);
  expect(result?.content).toBe('<style>\n.panel * { margin: 0; padding: 0; }</style><div class="panel"><img src="/image"></div>');
});

test('owned card output opts out of host formatting repairs', () => {
  expect(createDisplayResolver().skipFormattingHealing).toBe(true);
});


test('requests authored sibling structure from the host renderer', () => {
  expect(createDisplayResolver().skipInlineCardWrapping).toBe(true);
});
