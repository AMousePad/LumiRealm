
import { afterEach, expect, test } from 'bun:test';
import type { ActiveCard } from '../../src/interpreter/dispatch.js';
import { resetMacroInterceptorCache } from '../../src/state/chat/macro-interceptor-cache.js';
import { resetListenEditPreloadCache } from '../../src/interpreter/listenedit-preload.js';
import { createLumiInterceptors, type CreateLumiInterceptorsDeps } from '../../src/interceptors/lumi-hooks.js';

type MacroHandler = (ctx: any) => Promise<{ text: string; touchedVars: string[]; volatile: boolean }>;

let macroInterceptor: MacroHandler | null = null;
let ownedRules: unknown[] = [], lookups = 0, failLookup = false;
const prefs: Record<string, Record<string, string> | null> = { user: { toggle_imgmode: '1', toggle_auto: '0' } };

function install(userId = 'user'): void {
  macroInterceptor = null;
  (globalThis as any).spindle = {
    registerMacroInterceptor(handler: MacroHandler) { macroInterceptor = handler; },
    registerMessageContentProcessor() {},
    regex_scripts: { getActive: async ({ target }: { target: string }) => { lookups++; if (failLookup) throw new Error('unavailable'); return target === 'prompt' ? ownedRules : []; } },
    registerInterceptor() {},
    registerWorldInfoInterceptor() {},
    registerContextHandler() {},
    generate: { raw: async () => ({ content: '' }) },
    chat: { getMessages: async () => [] },
    chats: { get: async () => ({ metadata: {} }) },
    characters: { get: async () => ({ id: 'character', world_book_ids: [] }) },
    userStorage: {
      getJson: async (_p: string, o: any) => prefs[o.userId] ?? null,
      setJson: async () => {},
    },
  };
  const active = {
    ownerUserId: userId,
    card: { character_id: 'character', risuPayload: { triggers: [], lua_scripts: [], scriptstate_defaults: {}, at_actions: [], extra: {} } },
  } as unknown as ActiveCard;
  createLumiInterceptors({
    activeCardByChat: new Map([['chat', active]]),
    captureUserId() {},
    ensureActiveCardForChat: async () => active,
    getCachedSettingsSync: () => ({ legacyMediaFindings: false }),
    modulesByNamespaceFromCard: () => null,
    resolveReadonly: async (t: string) => t,
    log: { info() {}, warn() {}, error() {}, trace() {}, debug() {} },
    errMsg: String,
  } as unknown as CreateLumiInterceptorsDeps).registerAll();
}

afterEach(() => { resetMacroInterceptorCache(); resetListenEditPreloadCache(); delete (globalThis as any).spindle; });

async function resolve(template = '{{getglobalvar::toggle_imgmode}}/{{getglobalvar::toggle_auto}}', userId = 'user', extra: Record<string, unknown> = {}) {
  return await macroInterceptor!({
    template,
    env: {
      commit: false,
      names: { user: 'User', char: 'Char' },
      character: { name: 'Char', firstMessage: '', alternateGreetings: [] },
      chat: { id: 'chat', greetingIndex: 0, messageCount: 1, lastMessageId: 0 },
      system: {},
      variables: { local: {}, global: { toggle_imgmode: '0', toggle_auto: '1', other: 'k', outer: '{{getglobalvar::other}}' }, chat: {} },
      dynamicMacros: {},
      extra: {},
    },
    commit: false,
    phase: 'prompt',
    userId,
    ...extra,
  });
}

test('macro interceptor overlays persisted toggles without replacing ordinary globals', async () => {
  prefs.user = { toggle_imgmode: '1', toggle_auto: '0' };
  install();
  expect((await resolve()).text).toBe('1/0');
  expect((await resolve('{{getglobalvar::other}}')).text).toBe('k');
});

test('cached macro output follows preference initialization, edits and deletion', async () => {
  prefs.user = null;
  install();
  expect((await resolve()).text).toBe('0/1');
  prefs.user = { toggle_imgmode: '1', toggle_auto: '' };
  expect((await resolve()).text).toBe('1/');
  prefs.user = { toggle_imgmode: '0', toggle_auto: '0' };
  expect((await resolve()).text).toBe('0/0');
  prefs.user = {};
  expect((await resolve()).text).toBe('null/null');
});

test('macro preferences isolate users and reject owner mismatches', async () => {
  prefs.user = { toggle_imgmode: '1', toggle_auto: '0' };
  prefs.other = { toggle_imgmode: '2', toggle_auto: '1' };
  install();
  expect((await resolve()).text).toBe('1/0');
  install('other');
  expect((await resolve(undefined, 'other')).text).toBe('2/1');
  expect(await resolve()).toBeUndefined();
});

test('preference read errors reject instead of returning stale cached output', async () => {
  prefs.user = { toggle_imgmode: '1', toggle_auto: '0' };
  install();
  await resolve();
  (globalThis as any).spindle.userStorage.getJson = async () => { throw new Error('unavailable'); };
  await expect(resolve()).rejects.toThrow('Toggle preferences could not be read');
});

test('owned regex rules resolve macros returned by macros, owned preset text does not', async () => {
  prefs.user = {};
  install();
  const sourceOwner = { extensionIdentifier: 'lumirealm' };
  const nested = '{{getglobalvar::outer}}';
  const preset = { sourceOwner, sourceHint: 'prompt_source:preset_block' };
  expect(await resolve(nested, 'user', preset) as unknown).toBe('{{getglobalvar::other}}');
  expect((await resolve(nested, 'user', { sourceOwner })).text).toBe('k');
  expect(await resolve(nested, 'user', preset) as unknown).toBe('{{getglobalvar::other}}');

});

test('owned find patterns follow the cbs flag, and everything else is rule output', async () => {
  prefs.user = {};
  const sourceOwner = { extensionIdentifier: 'lumirealm' };
  const nested = '{{getglobalvar::outer}}';
  ownedRules = [
    { find_regex: `a${nested}`, flags: 'g', substitute_macros: 'escaped', metadata: { _risu: {} } },
    { find_regex: `b${nested}`, flags: 'g', substitute_macros: 'find', metadata: { _risu: { flag_actions: ['cbs'] } } },
    { find_regex: `d${nested}`, flags: 'g', substitute_macros: 'escaped', metadata: { _risu: {} } },
    { find_regex: `e${nested}`, flags: 'g', substitute_macros: 'none', metadata: { _risu: {} } },
    { find_regex: 'x', replace_string: `d${nested}`, flags: 'g', substitute_macros: 'escaped', metadata: { _risu: {} } },
  ];
  install();
  lookups = 0;
  expect((await resolve(`a${nested}`, 'user', { sourceOwner })).text).toBe(`a${nested}`);
  expect((await resolve(`b${nested}`, 'user', { sourceOwner })).text).toBe('b{{getglobalvar::other}}');
  for (const output of ['c', 'd', 'e']) expect((await resolve(`${output}${nested}`, 'user', { sourceOwner })).text).toBe(`${output}k`);
  expect(lookups).toBe(3);
  failLookup = true;
  install();
  expect((await resolve(`f${nested}`, 'user', { sourceOwner })).text).toBe('fk');
  failLookup = false;
  expect((await resolve(`g${nested}`, 'user', { sourceOwner })).text).toBe('gk');
  expect(lookups).toBe(9);
});
