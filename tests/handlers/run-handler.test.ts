import { expect, test } from 'bun:test';
import type { BackendToFrontend } from '../../src/types/messages.js';
import { createConnectionsHandlers } from '../../src/handlers/connections.js';
import { runHandler } from '../../src/handlers/run-handler.js';
import { createTogglesHandlers } from '../../src/handlers/toggles.js';
import { createVariablesHandlers } from '../../src/handlers/variables.js';

function context() {
  const sent: BackendToFrontend[] = [];
  const quiet = (): void => {};
  return { sent, userId: 'u', send: (msg: BackendToFrontend) => { sent.push(msg); }, log: { info: quiet, warn: quiet, error: quiet, debug: quiet }, errMsg: (err: unknown) => (err as Error).message };
}

test('sent and thrown errors name their request, and other messages stay as they are', async () => {
  const ctx = context();
  await runHandler({ type: 'update_settings' }, { ...ctx, frontendSessionId: 'tab' }, async inner => {
    inner.send({ type: 'error', message: 'refused' }, 'u');
    inner.send({ type: 'cards_updated', cards: [] }, 'u');
    throw new Error('disk full');
  });
  expect(ctx.sent).toEqual([
    { type: 'error', message: 'refused', request: 'update_settings' },
    { type: 'cards_updated', cards: [] },
    { type: 'error', message: 'disk full', request: 'update_settings' },
  ]);
});

test('errors carry the chat and reach only the tab that asked', async () => {
  const calls: unknown[][] = [];
  const ctx = { ...context(), frontendSessionId: 'tab', send: (...args: unknown[]) => { calls.push(args); } };
  await runHandler({ type: 'request_variables_snapshot', chatId: 'c' }, ctx, async () => { throw new Error('unreadable'); });
  expect(calls).toEqual([[{ type: 'error', message: 'unreadable', request: 'request_variables_snapshot', chatId: 'c' }, 'u', 'tab']]);
});

test('a chat that cannot be read is not reported as an empty one', async () => {
  const ctx = context();
  let getChat = async (): Promise<unknown> => { throw new Error('unreadable'); };
  const deps = { ensureActiveCardForChat: async () => null, getChat: () => getChat() } as never;
  const ask = async () => {
    await createVariablesHandlers(deps).request_variables_snapshot({ type: 'request_variables_snapshot', chatId: 'c' }, ctx);
    await createTogglesHandlers(deps).request_toggle_definitions({ type: 'request_toggle_definitions', chatId: 'c' }, ctx);
  };
  await expect(ask()).rejects.toThrow('unreadable');
  await expect(createTogglesHandlers(deps).request_toggle_definitions({ type: 'request_toggle_definitions', chatId: 'c' }, ctx)).rejects.toThrow('unreadable');
  expect(ctx.sent).toEqual([]);
  getChat = async () => ({});
  await ask();
  expect(ctx.sent.map(msg => msg.type)).toEqual(['set_variables', 'set_toggle_definitions']);
});

test('a connection list that could not be read is reported as such', async () => {
  const ctx = context();
  const handlers = createConnectionsHandlers({
    listConnectionsForUser: async () => { throw new Error('denied'); },
    listImageConnectionsForUser: async () => [],
    log: ctx.log,
  });
  await handlers.request_connections_list({ type: 'request_connections_list' }, ctx);
  await handlers.request_image_connections_list({ type: 'request_image_connections_list' }, ctx);
  expect(ctx.sent).toEqual([
    { type: 'connections_list_pushed', connections: [], error: 'denied' },
    { type: 'image_connections_list_pushed', connections: [] },
  ]);
});

test('a variable write that throws still names the variable', async () => {
  const ctx = context();
  const handlers = createVariablesHandlers({ writeLocalVariable: async () => { throw new Error('disk full'); } } as never);
  await handlers.delete_variable({ type: 'delete_variable', chatId: 'c', scope: 'local', key: 'mood' }, ctx);
  expect(ctx.sent).toEqual([{ type: 'error', message: 'Delete mood: disk full' }]);
});
