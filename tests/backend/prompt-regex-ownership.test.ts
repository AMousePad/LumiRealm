import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createActiveChat } from '../../src/backend/active-chat.js';

const globals = globalThis as { spindle?: unknown };
const previous = globals.spindle;
let claims: string[][] = [];

beforeEach(() => {
  claims = [];
  globals.spindle = {
    promptRegex: { setOwnedChats: (ids: string[]) => claims.push(ids) },
    sendToFrontend: () => {}, log: { info() {}, warn() {}, error() {} },
  };
});
afterEach(() => { globals.spindle = previous; });

test('a chat without a Risu card is owned only while a Risu preset is active', () => {
  const chat = createActiveChat({ warmUpPromptRegexRunner: async () => true });
  chat.sendSetActiveChat(null, null, 'u', 'native');
  expect(chat.isPromptRegexOwnedChat('native')).toBe(false);
  chat.setRisuPresetActive('u', true);
  expect(chat.isPromptRegexOwnedChat('native')).toBe(true);
  chat.setRisuPresetActive('u', false);
  expect(chat.isPromptRegexOwnedChat('native')).toBe(false);
  expect(claims).toEqual([['native'], []]);
});

test('an evicted card keeps the chat owned only when the preset still needs it', () => {
  const chat = createActiveChat({ warmUpPromptRegexRunner: async () => true });
  chat.sendSetActiveChat('a', null, 'u');
  chat.dropPromptRegexOwnershipForChat('a');
  expect(chat.isPromptRegexOwnedChat('a')).toBe(false);
  chat.setRisuPresetActive('u', true);
  chat.sendSetActiveChat('a', null, 'u');
  chat.dropPromptRegexOwnershipForChat('a');
  expect(chat.isPromptRegexOwnedChat('a')).toBe(true);
  chat.sendSetActiveChat(null, null, 'u');
  expect(chat.isPromptRegexOwnedChat('a')).toBe(false);
});

test('a runner that cannot start hands the chat back to the host', async () => {
  const chat = createActiveChat({ warmUpPromptRegexRunner: async () => false });
  chat.sendSetActiveChat('a', null, 'u');
  await Bun.sleep(0);
  expect(chat.isPromptRegexOwnedChat('a')).toBe(false);
});
