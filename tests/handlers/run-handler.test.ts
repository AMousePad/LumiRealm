import { expect, test } from 'bun:test';
import type { BackendToFrontend } from '../../src/types/messages.js';
import { createConnectionsHandlers } from '../../src/handlers/connections.js';
import { runHandler } from '../../src/handlers/run-handler.js';
import { createVariablesHandlers } from '../../src/handlers/variables.js';

function context() {
  const sent: BackendToFrontend[] = [];
  const quiet = (): void => {};
  return { sent, userId: 'u', send: (msg: BackendToFrontend) => { sent.push(msg); }, log: { info: quiet, warn: quiet, error: quiet, debug: quiet }, errMsg: (err: unknown) => (err as Error).message };
}

test('sent and thrown errors name their request, and other messages stay as they are', async () => {
  const ctx = context();
  await runHandler('update_settings', ctx, async inner => {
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
