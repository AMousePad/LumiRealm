import { expect, test } from 'bun:test';
import { createLumiInterceptors } from '../../src/interceptors/lumi-hooks.js';
import type { ActiveCard } from '../../src/interpreter/dispatch.js';

test('editing a reply never rewrites another message through an editoutput @@inject rule', async () => {
  let processor: ((ctx: unknown) => Promise<{ content?: string } | void>) | undefined;
  const edits: string[] = [];
  const noop = () => {};
  Object.assign(globalThis, { spindle: {
    registerMessageContentProcessor: (handler: typeof processor) => { processor = handler; },
    registerMacroInterceptor: noop, registerInterceptor: noop, registerContextHandler: noop, registerWorldInfoInterceptor: noop,
    chat: {
      getMessages: async () => ['greeting', 'first', 'second', 'third'].map((id) => ({ id, role: 'assistant', content: id })),
      updateMessage: async (_chatId: string, id: string) => { edits.push(id); },
    },
    generate: { raw: async () => ({ content: '' }) },
  } });
  const active = { ownerUserId: 'user', card: { character_id: 'character', risuPayload: {
    at_actions: [{ action: 'inject', script: { in: 'TAG', out: '@@inject' }, flag: 'g', phase: 'editoutput', order: 0 }],
  } } } as unknown as ActiveCard;
  createLumiInterceptors({
    captureUserId: noop,
    ensureActiveCardForChat: async () => active,
    log: { info: noop, warn: noop, error: noop, trace: noop, debug: noop },
    errMsg: String,
  } as unknown as Parameters<typeof createLumiInterceptors>[0]).registerAll();

  const write = (ctx: object) => processor!({ chatId: 'chat', content: 'new TAG text', isUser: false, userId: 'user', ...ctx });
  expect(await write({ messageId: 'third', origin: 'update' })).toEqual({ content: 'new  text' });
  expect(edits).toEqual(['third']);
  expect(await write({ origin: 'create' })).toEqual({ content: 'new  text' });
  expect(edits).toEqual(['third']);
});
