import { expect, test } from 'bun:test';
import { makeRisuTriggerRuntime } from '../../src/interpreter/runtime.js';
import { makeDispatcherScriptNS } from '../../src/interpreter/dispatcher.js';
import { interpretTrigger } from '../../src/interpreter/trigger-interpreter.js';
import type { HostApi } from '../../src/interpreter/host.js';
import type { TriggerEffect } from '../../src/core/schemas/triggerscript.js';

test('a failed request stores null for the V2 effect and the error text for the V1 effect', async () => {
  const api = {
    chat: { getMessages: async () => [], getMetadata: async () => null },
    characters: { get: async () => null },
    llm: { generate: async () => { throw new Error('boom'); } },
  } as unknown as HostApi;
  const runtime = await makeRisuTriggerRuntime(api, {}, makeDispatcherScriptNS(), { lowLevelAccess: true });
  const effect = [
    { type: 'v2RunLLM', value: 'q', valueType: 'value', outputVar: 'v2', model: 'model', indent: 0 },
    { type: 'runLLM', value: 'q', inputVar: 'v1' },
  ] as TriggerEffect[];
  await interpretTrigger({ type: 'manual', comment: '', conditions: [], effect }, runtime, console, { displayMode: false, lowLevelAccess: true });
  expect([runtime.getVar('v2'), runtime.getVar('v1')]).toEqual(['null', 'Error: boom']);
});
