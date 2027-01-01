import { afterEach, expect, test } from 'bun:test';
import type { LlmMessage } from '../../src/adapters/spindle-extras.js';
import { translateRisuPreset } from '../../src/core/preset/risup-translator.js';
import { applyPromptRegexToArray, listLivePromptRegexScripts } from '../../src/interceptors/prompt-regex-apply.js';

afterEach(() => { delete (globalThis as { spindle?: unknown }).spindle; });

test('Risu rules run on the chat and the greeting only, while other rules still see every message', async () => {
  const { regexScripts } = translateRisuPreset({ name: 'Neutral', regex: [
    { in: '<!--.*?-->', out: '', type: 'editprocess' }, { in: 'last', out: 'LAST', type: 'editinput' },
  ] });
  const own = { target: 'prompt', find_regex: 'x', replace_string: 'y', flags: 'g', substitute_macros: 'none', placement: ['user_input', 'ai_output'] };
  (globalThis as { spindle?: unknown }).spindle = { regex_scripts: { getActive: async () => [...regexScripts, own] } };
  const messages = [
    { role: 'user', content: 'Format x <!-- keep --> last' },
    { role: 'assistant', content: 'Hi<!-- a -->', __isChatHistory: true },
    { role: 'user', content: 'x <!-- b -->last', __isChatHistory: true },
    { role: 'assistant', content: '<!-- prefill -->' },
  ] as LlmMessage[];
  await applyPromptRegexToArray(messages, {
    phase: 'display', chatId: 'c', userName: 'U', charName: 'C', character: {}, chat: { messageCount: 2, lastMessageId: 1 }, variables: {},
  }, await listLivePromptRegexScripts('character', 'chat', 'user'));
  expect(messages.map(m => m.content)).toEqual(['Format y <!-- keep --> last', 'Hi', 'y LAST', '<!-- prefill -->']);
});
