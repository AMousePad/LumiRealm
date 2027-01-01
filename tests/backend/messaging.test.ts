import { afterEach, expect, test } from 'bun:test';
import { currentImportId, runAsImport } from '../../src/backend/import-scope.js';
import { send } from '../../src/backend/messaging.js';
import { makeMaybeFinalizeImport } from '../../src/boot/misc.js';
import { createLogHandlers } from '../../src/handlers/log.js';
import type { BackendToFrontend } from '../../src/types/messages.js';

const original = (globalThis as any).spindle;
afterEach(() => { (globalThis as any).spindle = original; });
function capture(): unknown[][] {
  const calls: unknown[][] = [];
  (globalThis as any).spindle = { sendToFrontend: (...args: unknown[]) => { calls.push(args); } };
  return calls;
}
const progress: BackendToFrontend = { type: 'import_progress', phase: 'decoding', message: '', fraction: null };
const later = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 1));

test('overlapping imports each mark their own progress, and only progress', async () => {
  const calls = capture();
  const importing = (id: string) => runAsImport(id, async () => { await later(); send(progress, 'u'); send({ type: 'cards_updated', cards: [] }, 'u'); });
  await Promise.all([importing('a'), importing('b')]);
  send(progress, 'u');
  expect(calls.map(([msg]) => msg)).toEqual([
    { ...progress, importId: 'a' }, { type: 'cards_updated', cards: [] },
    { ...progress, importId: 'b' }, { type: 'cards_updated', cards: [] }, progress,
  ]);
  expect(currentImportId()).toBeUndefined();
});

test('an import that ends after its SVGs still names itself', async () => {
  const sent: BackendToFrontend[] = [];
  const pendingImportCompletions = new Map([['c', { hasPendingSvgRaster: false, characterName: 'C', startedAt: 0, ownerUserId: 'u', importId: 'a' }]]);
  await makeMaybeFinalizeImport({
    pendingImportCompletions, send: msg => { sent.push(msg); }, listCards: async () => [], pushCards() {}, log: { info() {}, warn() {} }, errMsg: String,
  })('c');
  expect(sent).toMatchObject([{ type: 'import_progress', phase: 'done', importId: 'a' }]);
});

test('a log export only reaches the tab that asked for it', async () => {
  const calls = capture();
  const handlers = createLogHandlers({
    readHostBuild: async () => ({}), logStore: { snapshot: () => ({ events: [] }) }, lastActiveChatByUser: new Map(), extensionVersion: '1',
  } as never);
  await handlers.log_request_export({ type: 'log_request_export' }, { userId: 'u', frontendSessionId: 'tab-1', send } as never);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.slice(1)).toEqual(['u', { frontendSessionId: 'tab-1' }]);
});
