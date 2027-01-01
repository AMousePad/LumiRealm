import { afterEach, expect, test } from 'bun:test';
import { makeRisuTriggerRuntime } from '../../src/interpreter/runtime.js';
import { makeSpindleHost } from '../../src/interpreter/spindle-host.js';
import { naiCharacterRequest, orientResolution, withSavedOverride } from '../../src/interpreter/runtime/nai-characters.js';
import { divergenceLuaScriptNS, makeLuaDivergenceHost } from '../helpers/lua-risu-divergence.js';
import { clearLuaEngines } from '../helpers/lua-bridge.js';

afterEach(async () => { delete (globalThis as { spindle?: unknown }).spindle; await clearLuaEngines(); });

async function generate(options: string) {
  const host = makeLuaDivergenceHost();
  const calls: unknown[] = [];
  const api = { ...host.api, imageGen: { generate: async (prompt: string, opts?: unknown) => { calls.push({ prompt, opts }); return { imageDataUrl: 'data:image/png;base64,AA==' }; } },
    images: { uploadFromDataUrl: async (_url: string, name?: string) => { calls.push({ name }); return 'image'; } } };
  const runtime = await makeRisuTriggerRuntime(api, {}, divergenceLuaScriptNS, { binding: 'start', lowLevelAccess: true,
    naiSettings: { resolution: '832x1216' } as never });
  const result = await runtime.runLua(`onStart = async(function(id) return generateImage(id, 'scene', 'bad', ${options}):await() end)`);
  return { result, calls };
}

test('orientation, name and characters leave the plain parameters untouched', async () => {
  const { result, calls } = await generate("{orientation='landscape', name='hero', steps=9, characters={{prompt='(girl) \\\\(a\\\\)', negative='hat', x=0.5, y=3}, {prompt='boy'}}}");
  expect(result).toBe('{{inlay::image}}');
  const center = { x: 0.5, y: 0.9 }, auto = { x: 0, y: 0 };
  expect(calls).toEqual([{ prompt: 'scene', opts: { negativePrompt: 'bad', parameters: { resolution: '1216x832', steps: 9 }, novelAiRequest: { parameters: {
    use_coords: true,
    characterPrompts: [{ prompt: '{girl} (a)', uc: 'hat', center, enabled: true }, { prompt: 'boy', uc: '', center: auto, enabled: true }],
    v4_prompt: { caption: { char_captions: [{ char_caption: '{girl} (a)', centers: [center] }, { char_caption: 'boy', centers: [auto] }] }, use_coords: true },
    v4_negative_prompt: { caption: { char_captions: [{ char_caption: 'hat', centers: [center] }, { char_caption: '', centers: [auto] }] } },
  } } } }, { name: 'hero' }]);
});

test.each([
  ["{orientation='square'}", 'Error: Image orientation must be landscape or portrait, received square'],
  ["{characters={name='girl'}}", 'Error: Image characters must be a list with no gaps or named keys'],
  ["{characters={[1]={prompt='a'},[3]={prompt='b'}}}", 'Error: Image characters must be a list with no gaps or named keys'],
  ["{characters='girl'}", 'Error: Image characters must be a list with no gaps or named keys'],
])('options %s are rejected before generating', async (options, message) => {
  expect(await generate(options)).toEqual({ result: message, calls: [] });
});

test('an empty character table is a plain generation', async () => {
  const { calls } = await generate('{characters={}}');
  expect(calls[0]).toEqual({ prompt: 'scene', opts: { negativePrompt: 'bad', parameters: { resolution: '832x1216' } } });
});

test('coordinates follow the placement unless a boolean overrides them', () => {
  const coords = (options: Parameters<typeof naiCharacterRequest>[0]) => (naiCharacterRequest(options)!.parameters as { use_coords: boolean }).use_coords;
  expect(coords({ characters: [{ prompt: 'a' }] })).toBe(false);
  expect(coords({ characters: [{ prompt: 'a', y: 0.1 }] })).toBe(true);
  expect(coords({ characters: [{ prompt: 'a', y: 0.1 }], use_coords: false })).toBe(false);
  expect(coords({ characters: [{ prompt: 'a' }], use_coords: 'yes' })).toBe(false);
});

test('orientation reorders only a WxH resolution', () => {
  expect(orientResolution('832x1216', 'portrait')).toBe('832x1216');
  expect(orientResolution('1216x832', 'portrait')).toBe('832x1216');
  expect(orientResolution('1024x1024', 'landscape')).toBe('1024x1024');
  expect(orientResolution('auto', 'landscape')).toBe('auto');
});

test.each([['novel', true], ['other', false], [undefined, true]] as const)('character fields reach only a NovelAI connection (%p)', async (connectionId, applied) => {
  const sent: Record<string, unknown>[] = [];
  (globalThis as { spindle?: unknown }).spindle = { generate: { raw: async () => {} }, imageGen: {
    listConnections: async () => [{ id: 'other', provider: 'openai', is_default: false }, { id: 'novel', provider: 'novelai', is_default: true }],
    generate: async (input: Record<string, unknown>) => { sent.push(input); return 'image'; },
  } };
  const host = makeSpindleHost({ chatId: 'chat', characterId: 'character', userId: 'user' });
  await host.imageGen!.generate('scene', { ...(connectionId ? { connectionId } : {}), parameters: { steps: 1 }, novelAiRequest: { parameters: { use_coords: true } } });
  expect(sent[0]!.parameters).toEqual({ steps: 1, ...(applied ? { rawRequestOverride: '{"parameters":{"use_coords":true}}' } : {}) });
  expect(sent[0]).not.toHaveProperty('novelAiRequest');
});

test('a raw override saved on the connection is kept and wins', () => {
  const request = { parameters: { use_coords: true, v4_prompt: { use_coords: true } } };
  expect(JSON.parse(withSavedOverride(request, '{"model":"m","parameters":{"steps":5,"v4_prompt":{"use_order":true}}}')))
    .toEqual({ model: 'm', parameters: { use_coords: true, steps: 5, v4_prompt: { use_coords: true, use_order: true } } });
  for (const empty of [undefined, '', '  ']) expect(withSavedOverride(request, empty)).toBe(JSON.stringify(request));
  for (const invalid of ['{broken', '[1]']) expect(withSavedOverride(request, invalid)).toBe(invalid);
});
