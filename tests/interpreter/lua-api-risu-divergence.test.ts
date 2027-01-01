import { describe, expect, test } from 'bun:test';
import { captureLuaRuntime, divergenceLuaScriptNS, makeLuaDivergenceHost } from '../helpers/lua-risu-divergence.js';
import { makeRisuTriggerRuntime } from '../../src/interpreter/runtime.js';


// RisuAI e565563a288ebe4c65b6099a1645ba477d1c84b4, src/ts/process/scriptings.ts: runScripted declareAPI callbacks.
// Expected failures assert Risu's contract; promote each divergence to test when its adapter is fixed.
describe('Lua API Risu divergences', () => {
  test('control: reads and persists chat variables', async () => {
    const fixture = await captureLuaRuntime();
    expect(await fixture.call('getChatVar', 'x')).toBe('2');
    await fixture.call('setChatVar', 'x', '7');
    expect(await fixture.call('getChatVar', 'x')).toBe('7');
    await fixture.runtime.flush();
    expect(fixture.metadata.chat_variables).toEqual({ x: '7' });
  });

  for (const name of ['setChatVarChanged', 'getChatData', 'getChatRole', 'getRecentChatsMain']) {
    test(`registers ${name}`, async () => {
      const fixture = await captureLuaRuntime();
      expect(typeof fixture.globals[name]).toBe('function');
    });
  }

  test('getChat includes the original message timestamp', async () => {
    const fixture = await captureLuaRuntime();
    expect(JSON.parse(String(await fixture.call('getChatMain', 0)))).toEqual({
      role: 'user', data: 'Hello', time: 1700000000000, chatId: 'user',
    });
  });

  test('getFullChat includes timestamps for every message', async () => {
    const fixture = await captureLuaRuntime();
    expect(JSON.parse(String(await fixture.call('getFullChatMain')))).toEqual([
      { role: 'user', data: 'Hello', time: 1700000000000, chatId: 'user' },
      { role: 'char', data: 'Welcome', time: 1700000005000, chatId: 'reply' },
    ]);
  });

  test('control: negative integer getChat reads the last message', async () => {
    const fixture = await captureLuaRuntime();
    expect(JSON.parse(String(await fixture.call('getChatMain', -1))).data).toBe('Welcome');
  });

  for (const index of [0.5, -0.5, NaN]) {
    test(`getChat applies Array.at coercion to ${index}`, async () => {
      const fixture = await captureLuaRuntime();
      const message = JSON.parse(String(await fixture.call('getChatMain', index)));
      expect(message?.data).toBe('Hello');
    });
  }

  test('setChat truncates a fractional index before editing', async () => {
    const fixture = await captureLuaRuntime();
    await fixture.call('setChat', 0.5, 'Edited');
    await fixture.runtime.flush();
    expect(fixture.messages.find(message => message.id === 'user')?.content).toBe('Edited');
  });

  test('setChatRole accepts a negative index', async () => {
    const fixture = await captureLuaRuntime();
    await fixture.call('setChatRole', -1, 'user');
    await fixture.runtime.flush();
    const messages = JSON.parse(String(await fixture.call('getFullChatMain')));
    expect(messages.at(-1)?.role).toBe('user');
  });

  for (const index of [0.5, -0.5, NaN]) {
    test(`removeChat applies splice coercion to ${index} in persisted messages`, async () => {
      const fixture = await captureLuaRuntime();
      await fixture.call('removeChat', index);
      await fixture.runtime.flush();
      expect(fixture.messages.map(message => message.content)).toEqual(['Greeting', 'Welcome']);
    });
  }

  test('control: removeChat persists an integer deletion', async () => {
    const fixture = await captureLuaRuntime();
    await fixture.call('removeChat', 0);
    await fixture.runtime.flush();
    expect(fixture.messages.map(message => message.content)).toEqual(['Greeting', 'Welcome']);
  });

  test('getLoreBooks filters by exact comment and returns parsed entry objects', async () => {
    const fixture = await captureLuaRuntime({ templateContext: async () => ({ variables: {}, character: {}, chat: {}, commit: false, chatId: 'test-chat', charName: 'Character', userName: 'User' }) });
    const books = JSON.parse(String(await fixture.call('getLoreBooksMain', 'Inventory')));
    expect(books).toEqual([expect.objectContaining({ comment: 'Inventory', content: 'Item Character' })]);
  });

  test('getLoreBooks returns no entries for a missing comment', async () => {
    const fixture = await captureLuaRuntime();
    expect(JSON.parse(String(await fixture.call('getLoreBooksMain', 'Missing')))).toEqual([]);
  });

  test('upsertLocalLoreBook leaves the character world book unchanged', async () => {
    const fixture = await captureLuaRuntime();
    const original = structuredClone(fixture.entries);
    await fixture.call('upsertLocalLoreBook', 'Inventory', 'New inventory', {
      key: 'item', insertOrder: 200, alwaysActive: true, secondKey: 'other', regex: true,
    });
    await fixture.runtime.flush();
    expect(fixture.entries).toEqual(original);
    expect(fixture.metadata.lumirealm_local_lore).toEqual([{ comment: 'Inventory', content: 'New inventory', key: 'item',
      insertorder: 200, alwaysActive: true, secondkey: 'other', useRegex: true, selective: true, mode: 'normal' }]);
  });

  test('loadLoreBooksMain returns role/data records rather than content strings', async () => {
    const fixture = await captureLuaRuntime();
    const books: unknown[] = JSON.parse(String(await fixture.call('loadLoreBooksMain', 0)));
    expect(books).toEqual([{ data: 'Item Character', role: 'char' }]);
  });

  test('loadLoreBooksMain returns undefined without low-level access', async () => {
    const fixture = await captureLuaRuntime({ lowLevelAccess: false });
    expect(await fixture.call('loadLoreBooksMain', 0)).toBeUndefined();
  });

  test('simpleLLM host callback returns a success/result object', async () => {
    const fixture = await captureLuaRuntime();
    expect(await fixture.call('simpleLLM', 'Prompt')).toEqual({ success: true, result: 'Generated' });
  });

  for (const name of ['simpleLLM', 'LLMMain', 'axLLMMain']) {
    test(`${name} host callback returns undefined without low-level access`, async () => {
      const fixture = await captureLuaRuntime({ lowLevelAccess: false });
      const prompt = name === 'simpleLLM' ? 'Prompt' : '[{"role":"user","content":"Prompt"}]';
      expect(await fixture.call(name, prompt, false, '{}')).toBeUndefined();
    });
  }

  test.each(['LLMMain', 'axLLMMain'])('%s rejects invalid prompt JSON before denied access', async name => {
    const fixture = await captureLuaRuntime({ lowLevelAccess: false });
    await expect(fixture.call(name, '[')).rejects.toThrow();
    expect(fixture.generated).toEqual([]);
  });

  test('control: denied LLM calls never reach the provider', async () => {
    const fixture = await captureLuaRuntime({ lowLevelAccess: false });
    await fixture.call('simpleLLM', 'Prompt');
    await fixture.call('LLMMain', '[]', false, '{}');
    await fixture.call('axLLMMain', '[]', false, '{}');
    expect(fixture.generated).toEqual([]);
  });

  test('control: LLMMain returns JSON containing success and result', async () => {
    const fixture = await captureLuaRuntime();
    expect(JSON.parse(String(await fixture.call('LLMMain', '[]', false, '{}')))).toEqual({
      success: true, result: 'Generated',
    });
  });

  test('getBackgroundEmbedding reads character background HTML', async () => {
    const fixture = await captureLuaRuntime();
    expect(await fixture.call('getBackgroundEmbedding')).toBe('<div>Background</div>');
  });

  test('setBackgroundEmbedding persists character background HTML', async () => {
    const fixture = await captureLuaRuntime();
    await fixture.call('setBackgroundEmbedding', '<div>Changed</div>');
    await fixture.runtime.flush();
    expect(fixture.character.backgroundHTML).toBe('<div>Changed</div>');
  });

  test('setCharacterFirstMessage returns true after a valid update', async () => {
    const fixture = await captureLuaRuntime();
    expect(await fixture.call('setCharacterFirstMessage', 'Changed')).toBe(true);
  });

  test('setCharacterFirstMessage rejects non-string data without a mutation', async () => {
    const fixture = await captureLuaRuntime();
    const result = await fixture.call('setCharacterFirstMessage', 42);
    expect({ result, firstMessage: fixture.character.firstMessage }).toEqual({ result: false, firstMessage: 'Greeting' });
  });

  test('control: setCharacterFirstMessage persists valid text', async () => {
    const fixture = await captureLuaRuntime();
    await fixture.call('setCharacterFirstMessage', 'Changed');
    await fixture.runtime.flush();
    expect(fixture.character.firstMessage).toBe('Changed');
  });

  test('sleep resolves true', async () => {
    const fixture = await captureLuaRuntime();
    expect(await fixture.call('sleep', 0)).toBe(true);
  });

  test.each([[undefined, 'Greeting'], [null, 'Greeting'], [-1, 'Greeting'], [0, 'Alt 0'], [1, 'Alt 1'], [2, ''], [0.5, '']] as const)(
    'getCharacterFirstMessage(%p) returns %p', async (index, expected) => {
      const fixture = await captureLuaRuntime();
      expect(await fixture.call('getCharacterFirstMessage', index)).toBe(expected);
    });

  test.each([[-1, 'Greeting'], [0, 'Alt 0'], [1, 'Alt 1'], [7, '']] as const)(
    'getCharacterLastMessage falls back to greeting %p', async (selectedAlternateGreetingIndex, expected) => {
      const fixture = await captureLuaRuntime({ templateContext: async () => ({ variables: {}, character: { selectedAlternateGreetingIndex }, chat: {}, commit: false, chatId: 'test-chat', charName: 'Character', userName: 'User' }) });
      expect(await fixture.call('getCharacterLastMessage')).toBe('Welcome');
      await fixture.call('cutChat', 0, 1);
      expect(await fixture.call('getCharacterLastMessage')).toBe(expected);
    });

  test('alertInput passes its default value to the dialog', async () => {
    const host = makeLuaDivergenceHost();
    const shown: unknown[] = [];
    const ui = { prompt: async (...args: unknown[]) => { shown.push(args); return String(args[1]); } } as unknown as NonNullable<typeof host.api.ui>;
    const runtime = await makeRisuTriggerRuntime({ ...host.api, ui }, {}, divergenceLuaScriptNS, { binding: 'start' });
    await runtime.runLua(`onStart = async(function(id)
      setChatVar(id, 'x', alertInput(id, 'Name?', 'Ann'):await() .. '|' .. alertInput(id, 'Name?'):await())
    end)`);
    await runtime.flush();
    expect(shown).toEqual([['Name?', 'Ann'], ['Name?', '']]);
    expect(host.metadata.chat_variables).toEqual({ x: 'Ann|' });
  });

  test('axLLM modes choose the submodel connection only for submodel', async () => {
    const fixture = await captureLuaRuntime({ auxConnectionId: 'aux', submodelConnectionId: 'sub', submodelModelOverride: 'small' });
    const used = async (options: string) => {
      fixture.generated.length = 0;
      await fixture.call('axLLMMain', '[]', false, options);
      const { connectionId, model } = fixture.generated[0] as { connectionId?: string; model?: string };
      return [connectionId, model];
    };
    for (const options of ['[]', '{}', '', '{"mode":null}', 'broken', '"text"', ...['emotion', 'memory', 'otherAx', 'translate'].map(mode => JSON.stringify({ mode }))]) {
      expect(await used(options)).toEqual(['aux', undefined]);
    }
    expect(await used('{"mode":"submodel"}')).toEqual(['sub', 'small']);
  });

  test.each(['model', 'SUBMODEL', '', 5, false])('axLLM reports the invalid mode %p without a request', async mode => {
    const fixture = await captureLuaRuntime();
    expect(JSON.parse(String(await fixture.call('axLLMMain', '[]', false, JSON.stringify({ mode })))))
      .toEqual({ success: false, result: 'Error: Invalid axLLM mode: ' + mode });
    expect(fixture.generated).toEqual([]);
  });
});
