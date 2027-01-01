import { afterEach, expect, spyOn, test } from 'bun:test';
import { mapRegex } from '../../src/core/mappers/regex.js';
import { createDisplayResolver } from '../helpers/snapshot-display.js';
import { clearDisplaySnapshot, setDisplaySnapshot, type DisplaySnapshot } from '../../src/display/snapshot.js';
import { clearLuaEngines } from '../helpers/lua-bridge.js';

function snapshot(hook: string): DisplaySnapshot {
  const messages = [
    { role: 'user' as const, content: 'User0', createdAt: 1000 }, { role: 'assistant' as const, content: 'Assistant1', createdAt: 2000 },
    { role: 'user' as const, content: 'User2', createdAt: 3000 }, { role: 'assistant' as const, content: 'Assistant3', createdAt: 4000 },
  ];
  return {
    chatId: 'display-stages', characterId: 'character', userName: 'User', charName: 'Character',
    personaText: '', personaImage: '', personaImageId: null, chatAuthorsNote: null,
    character: {
      description: '{{char}}', personality: '', scenario: '', exampleDialogue: '', mainPrompt: '',
      postHistoryInstructions: '', creatorNotes: '', jailbreakPrompt: '', globalNote: '', authorsNote: '',
      firstMessage: 'Greeting', alternateGreetings: [], selectedAlternateGreetingIndex: -1,
      additionalAssets: { pic: { imageIds: ['picture'], ext: 'png' } }, emotionImages: {}, image: '', imageId: null,
    },
    chat: { messageCount: 5, lastMessage: 'Assistant3', lastUserMessage: 'User2', lastCharMessage: 'Assistant3', lastMessageId: 4, messages },
    vars: { local: { x: '2', inner: '{{char}}', outer: '{{getvar::inner}}', key: 'inner', temp: '{{settempvar::scratch::changed}}',
      deep1: '{{getvar::deep2}}', deep2: '{{getvar::deep3}}', deep3: '{{getvar::deep4}}', deep4: '{{getvar::deep5}}', deep5: '{{getvar::deep6}}', deep6: 'DEEP' }, global: {}, chat: {} },
    scriptstateDefaults: {}, screenWidth: 1280, screenHeight: 720, legacyMediaFindings: false,
    modulesByNamespace: {}, lorebook: [], hasEditDisplayLua: Boolean(hook), hasEditAtActions: false,
    luaTriggers: hook ? [{ source: { type: 'manual', comment: '', conditions: [], effect: [{ type: 'triggerlua' }] }, luaCode: hook }] : [],
    messagesHost: [{ id: 'greeting', role: 'assistant', content: 'Greeting' }, ...messages.map((message, index) => ({ id: `message-${index}`, ...message }))],
    lorebookHost: [], atActions: [], compiledLibraries: [],
  };
}

const returns = (text: string) => `listenEdit("editDisplay", function(id, data, meta) return [=[${text}]=] end)`;
const identity = 'listenEdit("editDisplay", function(id, data, meta) return data end)';
const picture = '<img src="/api/v1/images/picture" alt="/api/v1/images/picture" style=" "/>';
const file = (text: string) => `{{file::note.txt::${Buffer.from(text).toString('base64')}}}`;
type Fixture = {
  name: string; input?: string; hook?: string; expected: string; index?: number;
  description?: string; native?: boolean; body?: string;
  rules?: readonly (readonly [string, string, string?])[];
};
const fixtures: Fixture[] = [
  { name: 'nested results resolve through the post-hook passes', input: '{{getvar::outer}}', expected: 'Character' },
  { name: 'a second caller pass still resolves the first pass output', input: '{{getvar::inner}}', expected: 'Character' },
  { name: 'an identity listener retains the same parse stages', input: '{{getvar::outer}}', hook: identity, expected: 'Character' },
  { name: 'hook output expands nested results', hook: returns('{{getvar::outer}}'), expected: 'Character' },
  { name: 'hook output stops after five passes', hook: returns('{{getvar::deep1}}'), expected: '{{getvar::deep6}}' },
  { name: 'nested arguments still resolve before their handler', hook: returns('{{getvar::{{getvar::key}}}}'), expected: 'Character' },
  { name: 'explicit Lua cbs runs a single pass', hook: 'listenEdit("editDisplay", function(id, data) return tostring(cbs("{{getvar::outer}}") == "{{getvar::inner}}") end)', expected: 'true' },
  { name: 'character field handlers retain their explicit recursive parse', hook: returns('{{description}}'), expected: 'Character' },
  { name: 'the initial display caller still removes inactive writes', input: '{{setvar::x::9}}|{{getvar::x}}', hook: identity, expected: '|2' },
  { name: 'post-hook inactive writes remain literal', hook: returns('{{SET_VAR:x:9}}|{{addvar::x::1}}|{{setdefaultvar::fresh::9}}|{{getvar::x}}'), expected: '{{SET_VAR:x:9}}|{{addvar::x::1}}|{{setdefaultvar::fresh::9}}|2' },
  { name: 'returned temporary setters run in a later pass without reaching earlier reads', hook: returns('{{getvar::temp}}|{{tempvar::scratch}}'), expected: '|' },
  { name: 'direct temporary setters still execute', hook: returns('{{settempvar::scratch::ok}}{{tempvar::scratch}}'), expected: 'ok' },
  ...([-1, 0, 3] as const).map(index => ({ name: `post-hook context retains message index ${index}`, index, hook: returns('{{chatindex}}|{{role}}|{{isfirstmsg}}'), expected: index === -1 ? '-1|char|1' : index === 0 ? '0|user|0' : '3|char|0' })),
  { name: 'a later regex matches the fully resolved hook output', hook: returns('{{getvar::inner}}'), rules: [['Character', 'matched']], expected: 'matched' },
  { name: 'an unmatched regex leaves the resolved text alone', input: '{{getvar::outer}}', rules: [['absent', 'unused']], expected: 'Character' },
  { name: 'a regex-created result expands fully', rules: [['text', '{{getvar::outer}}']], expected: 'Character' },
  { name: 'a regex-created result stops after five passes', rules: [['text', '{{getvar::deep1}}']], expected: '{{getvar::deep6}}' },
  { name: 'an unmatched rule adds no passes of its own', rules: [['text', '{{getvar::deep1}}'], ['absent', 'unused']], expected: '{{getvar::deep6}}' },
  { name: 'a matched rule continues the remaining passes', rules: [['text', '{{getvar::deep1}}|a'], ['a$', 'b']], expected: 'DEEP|b' },
  { name: 'moved text is resolved after the move', rules: [['text', '@@move_top {{getvar::outer}}']], expected: 'Character\n' },
  { name: 'CBS find patterns expand ordinary results once', hook: returns('{{getvar::deep1}}'), rules: [['{{getvar::deep5}}', 'matched', 'g<cbs>']], expected: 'matched' },
  { name: 'CBS find patterns preserve inactive writes', hook: returns('{{SET_VAR:x:9}}'), rules: [['{{SET_VAR:x:9}}', 'matched', 'g<cbs>']], expected: 'matched' },
  { name: 'move actions use the same CBS find context', hook: returns('{{getvar::deep1}}'), rules: [['{{getvar::deep5}}', '@@move_top keep', 'gi<cbs>']], expected: 'keep\n' },
  { name: 'invalid Unicode move patterns preserve the prior text', hook: returns('{{getvar::deep1}}'), rules: [['{{getvar::deep5}}', '@@move_top keep', 'g<cbs>']], expected: '{{getvar::deep6}}' },
  { name: 'regex-created inactive writes remain literal', rules: [['text', '{{setvar::x::9}}']], expected: '{{setvar::x::9}}' },
  { name: 'unmatched metadata rules do not add a parser pass', hook: returns('{{getvar::deep1}}'), rules: [['absent', 'unused', 'g<no_end_nl>']], expected: '{{getvar::deep6}}' },
  { name: 'initial comments remain visible', input: '{{comment::note}}', expected: '<div class="risu-comment x-risu-risu-comment">note</div>' },
  { name: 'initial files show their names', input: '{{file::note.txt::SGVsbG8=}}', expected: '<br><div class="x-risu-risu-file">note.txt</div><br>' },
  { name: 'hook comments are hidden', hook: returns('{{comment::note}}'), expected: '' },
  { name: 'hook files decode their contents', hook: returns('{{file::note.txt::SGVsbG8=}}'), expected: 'Hello' },
  { name: 'regex comments are hidden', rules: [['text', '{{comment::note}}']], expected: '' },
  { name: 'regex files decode their contents', rules: [['text', '{{file::note.txt::SGVsbG8=}}']], expected: 'Hello' },
  { name: 'Lua cbs uses nonvisual comment and file behavior', hook: 'listenEdit("editDisplay", function(id, data) return tostring(cbs("{{comment::note}}") == "") .. "|" .. cbs("{{file::note.txt::SGVsbG8=}}") end)', expected: 'true|Hello' },
  { name: 'character field reparsing shows comments during the initial pass', input: '{{description}}', description: '{{comment::note}}', expected: '<div class="risu-comment x-risu-risu-comment">note</div>' },
  { name: 'character field reparsing shows file names during the initial pass', input: '{{description}}', description: '{{file::note.txt::SGVsbG8=}}', expected: '<br><div class="x-risu-risu-file">note.txt</div><br>' },
  { name: 'function calls retain initial visualization', input: '{{#func visual}}{{comment::note}}{{/func}}{{call::visual}}', expected: '<div class="risu-comment x-risu-risu-comment">note</div>' },
  { name: 'function calls retain post-hook visualization', hook: returns('{{#func visual}}{{comment::note}}{{/func}}{{call::visual}}'), expected: '' },
  { name: 'nonvisual post-hook parsing still resolves missing assets', hook: returns('{{source::missing}}'), expected: '' },
  { name: 'nonvisual regex parsing still resolves missing assets', rules: [['text', '{{source::missing}}']], expected: '' },
  { name: 'native comment replacements retain their display behavior', native: true, rules: [['text', '{{comment::note}}']], expected: '<div class="risu-comment x-risu-risu-comment">note</div>' },
  { name: 'native file replacements retain their display behavior', native: true, rules: [['text', '{{file::note.txt::SGVsbG8=}}']], expected: '<br><div class="x-risu-risu-file">note.txt</div><br>' },
  { name: 'hook-decoded images resolve after the body stage', hook: returns(file('{{img::pic}}')), body: '{{img::pic}}', expected: picture },
  { name: 'regex-decoded images resolve after the final rule', rules: [['text', file('{{img::pic}}')]], expected: picture },
  { name: 'a regex can match a hook-decoded asset before rendering', hook: returns(file('{{img::pic}}')), rules: [['\\{\\{img::pic\\}\\}', 'matched']], expected: 'matched' },
  { name: 'a regex can match a direct hook asset before rendering', hook: returns('{{img::pic}}'), body: '{{img::pic}}', rules: [['\\{\\{img::pic\\}\\}', 'matched']], expected: 'matched' },
  { name: 'later regex sees the asset token created by an earlier rule', rules: [['text', '{{img::pic}}'], ['\\{\\{img::pic\\}\\}', 'matched']], expected: 'matched' },
  { name: 'an unmatched later rule does not resolve an asset early', rules: [['text', file('{{img::pic}}')], ['absent', 'unused'], ['\\{\\{img::pic\\}\\}', 'matched']], expected: 'matched' },
  { name: 'decoded macros resolve in a later pass while writes stay literal', hook: returns(file('{{img::pic}}|{{char}}|{{setvar::x::9}}|{{settempvar::scratch::changed}}')), expected: `${picture}|Character|{{setvar::x::9}}|` },
  { name: 'initial images are still rendered before the hook', input: '{{img::pic}}', hook: 'listenEdit("editDisplay", function(id, data) return string.find(data, "<img", 1, true) and "rendered" or "literal" end)', expected: 'rendered' },
  { name: 'normal display removes a late background asset', hook: returns('{{bg::pic}}'), body: '{{bg::pic}}', expected: '' },
  { name: 'final asset matching preserves case-sensitive macro syntax', hook: returns(file('{{IMG::pic}}|{{img::}}')), expected: '{{IMG::pic}}|{{img::}}' },
  { name: 'decoded inlays render like direct ones', hook: returns(file('{{inlay::missing}}') + '|{{inlay::missing}}'), expected: '<img src="/api/v1/images/missing"/>|<img src="/api/v1/images/missing"/>' },
  { name: 'ordinary prose retains literal punctuation', input: 'Text { } # }}} 한글', body: 'Text { } # }}} 한글', expected: 'Text { } # }}} 한글' },
  { name: 'legacy angle identities still enter the caller parser', input: '<char> / <USER>', expected: 'Character / User' },
  { name: 'normalized asset names remain literal for later rules', hook: returns('{{ _IM-G::pic}}'), body: '{{ _IM-G::pic}}', rules: [['\\{\\{ _IM-G::pic\\}\\}', 'matched']], expected: 'matched' },
  { name: 'unfinished asset prefixes remain literal', hook: returns(file('{{img::'.repeat(512))), expected: '{{img::'.repeat(512) },
  { name: 'a final asset is resolved before an unfinished suffix', hook: returns(file('{{img::pic}}' + '{{img::'.repeat(512))), expected: picture + '{{img::'.repeat(512) },
  { name: 'initial asset removal does not trigger an unchanged final pass', input: '{{im{{bg::pic}}g::pic}}', body: '{{img::pic}}', expected: '{{img::pic}}' },
  { name: 'net unchanged regex output skips the final asset pass', input: '{{im{{bg::pic}}g::pic}}', rules: [['img', 'raw'], ['raw', 'img']], expected: '{{img::pic}}' },
  { name: 'changed regex output triggers the final asset pass', input: '{{im{{bg::pic}}g::pic}}', rules: [['img', 'raw']], expected: '/api/v1/images/picture' },
  { name: 'initial unfinished asset prefixes remain literal', input: '{{img::'.repeat(256), expected: '{{img::'.repeat(256) },
  { name: 'initial string conditions distinguish missing and empty needles', input: '{{startswith::abc}}|{{startswith::abc::}}', expected: '0|1' },
  { name: 'hook string arguments retain JavaScript defaults', hook: returns('{{split::abc}}|{{join::["a","b"]}}|{{replace::abc::b}}'), expected: '["abc"]|a,b|aundefinedc' },
  { name: 'regex string arguments retain JavaScript defaults', rules: [['text', '{{split::abc}}|{{join::["a","b"]}}|{{replace::abc::b}}']], expected: '["abc"]|a,b|aundefinedc' },
  { name: 'a regex can match a string macro with missing input', hook: returns('{{trim}}'), body: '{{trim}}', rules: [['\\{\\{trim\\}\\}', 'matched']], expected: 'matched' },
];

afterEach(async () => { clearDisplaySnapshot('display-stages'); await clearLuaEngines(); });

for (const fixture of fixtures) {
  test(fixture.name, async () => {
    const base = snapshot(fixture.hook ?? '');
    const snap = fixture.description === undefined ? base
      : { ...base, character: { ...base.character, description: fixture.description } };
    setDisplaySnapshot(snap);
    const index = fixture.index ?? 3;
    const context = {
      chatId: snap.chatId, characterId: snap.characterId, isUser: index === 0, depth: 3 - index,
      messageId: index === -1 ? 'greeting' : `message-${index}`, messageIndex: index + 1,
      role: index === 0 ? 'user' : 'assistant',
    };
    const writes: unknown[] = [];
    const network = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network request'));
    try {
      const resolver = createDisplayResolver((_chatId, values) => { writes.push(values); });
      const body = await resolver.resolveBody({ content: fixture.input ?? 'text', context });
      expect(body).not.toBeNull();
      if (fixture.body !== undefined) expect(body!.content).toBe(fixture.body);
      const scripts = mapRegex((fixture.rules ?? []).map(([find, out, flag]) => ({
        in: find, out, flag: flag ?? 'g', ableFlag: true, type: 'editdisplay', comment: '',
      })), { characterId: snap.characterId }).rows;
      const final = await resolver.applyScripts({
        ...body!, context,
        scripts: fixture.native ? scripts.map(script => ({ ...script, metadata: {} })) : [...scripts],
      });
      expect(final?.content).toBe(fixture.expected);
      expect(snap.vars.local.x).toBe('2');
      expect(writes).toEqual([]);
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });
}
