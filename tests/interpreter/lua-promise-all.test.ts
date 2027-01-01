import { describe, expect, test } from 'bun:test';
import { execute } from '../helpers/lua-bridge.js';

describe('Lua Promise.all', () => {
  test('awaits host promises in input order and accepts resolved and plain values', async () => {
    const completed: string[] = [];
    const result = await execute(`
probe = async(function()
  local first = work('first')
  local second = work('second')
  return Promise.all({first, second, Promise.resolve('third'), false}):await()
end)`, {
      work: async (value: unknown) => {
        if (value === 'first') await new Promise(resolve => setTimeout(resolve, 5));
        completed.push(String(value));
        return value;
      },
    }, { entry: 'probe' });
    expect(completed).toEqual(['second', 'first']);
    expect(result).toEqual(['first', 'second', 'third', false]);
  });

  test('uses the native Promise.all array contract', async () => {
    expect(await execute(`
probe = async(function()
  local worker = async(function(value) return value end)
  local ok, err = pcall(function() return Promise.all({}):await() end)
  local values = Promise.all({worker('one'), worker('two')}):await()
  return {ok, tostring(err), values[1], values[2]}
end)`, {}, { entry: 'probe' })).toEqual([false, 'argument must be an array of promises', 'one', 'two']);
  });

  test('host objects reach scripts as plain tables', async () => {
    expect(await execute(`
probe = async(function()
  local value = reply():await()
  local keys = 0
  for _ in pairs(value.list) do keys = keys + 1 end
  return {type(value), json.encode(value.list), keys, value.result}
end)`, { reply: async () => ({ result: 'text', list: ['a', 'b'] }) }, { entry: 'probe' })).toEqual(['table', '["a","b"]', 2, 'text']);
  });

  test('propagates rejected workers through the aggregate await', async () => {
    await expect(execute(`
probe = async(function()
  return Promise.all({Promise.resolve('ok'), Promise.create(function(resolve, reject) reject('worker failed') end)}):await()
end)`, {}, { entry: 'probe' })).rejects.toThrow('worker failed');
  });
});
