import { afterEach, expect, test } from 'bun:test';
import { makeSeedAuthorsNoteFromDepthPrompt } from '../../../src/boot/misc.js';
import type { HostApi } from '../../../src/interpreter/host.js';
import { makeCharacterNoteApi } from '../../../src/interpreter/runtime/character-note.js';
import { makeVarsApi } from '../../../src/interpreter/runtime/vars.js';
import { makeSpindleHost } from '../../../src/interpreter/spindle-host.js';
import { runChatMetadataExclusive } from '../../../src/state/chat/chat-metadata-queue.js';

const original = (globalThis as any).spindle;
afterEach(() => { (globalThis as any).spindle = original; });

test('prompt injection and both author note writes keep what another writer saved meanwhile', async () => {
  let metadata: Record<string, unknown> = {};
  const pause = () => new Promise(resolve => setTimeout(resolve, 2));
  const chats = {
    get: async () => { const seen = structuredClone(metadata); await pause(); return { metadata: seen }; },
    update: async (_id: string, patch: { metadata: Record<string, unknown> }) => { await pause(); metadata = patch.metadata; },
  };
  (globalThis as any).spindle = { generate: { raw() {} }, chats };
  const host = makeSpindleHost({ chatId: 'c', characterId: 'x', userId: 'u' });
  const vars = makeVarsApi({ varsCache: {}, localScopes: new Map(), dirty: { value: false }, characterId: null });
  const pin = (key: string) => runChatMetadataExclusive('c', async () => {
    const chat = await chats.get();
    await chats.update('c', { metadata: { ...chat.metadata, [key]: true } });
  });
  await Promise.all([
    host.chat.inject('id', 'text'), pin('a'),
    makeCharacterNoteApi(host as HostApi, { characterId: null, chatId: 'c', data: {} }, vars).setAuthorNote('note'), pin('b'),
    makeSeedAuthorsNoteFromDepthPrompt({ log: { info() {}, warn() {} }, errMsg: String })('c', 'u', { depth_prompt: { prompt: 'seed', depth: 2, role: 'system' } }), pin('d'),
  ]);
  expect(metadata).toMatchObject({ a: true, b: true, d: true, _risu_pending_injections: [{ id: 'id' }], authors_note: { content: 'note' } });
});
