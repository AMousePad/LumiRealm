import { expect, test } from 'bun:test';
import type { BackendToFrontend, RepairApplyResult } from '../../src/types/messages.js';
import { createRepairHandlers } from '../../src/handlers/repair.js';

const OPTIONS = { applyStaleCharRegex: false, applyStaleModuleRegex: false, applyDeadJournals: true, applyForceRetranslate: false };
const RESULT: RepairApplyResult = {
  staleModuleRegexDeleted: 0, staleCharRegexDeleted: 0, deadJournalsCleared: 2, charactersRetranslated: 0, charactersSkippedLegacy: 0,
  modulesReattached: 0, modulesScrubbed: 0, failures: [], elapsedMs: 1,
};

test('the result of the last repair can be asked for again by the same request only', async () => {
  const sent: BackendToFrontend[] = [];
  const log = { info() {}, warn() {}, error() {} };
  const ctx = { userId: 'u', send: (msg: BackendToFrontend) => { sent.push(msg); }, log, errMsg: String };
  let finish = (_: RepairApplyResult): void => {};
  const handlers = createRepairHandlers({
    assetUploadsInFlightRef: { current: 0 }, repairInFlightByUser: new Set(),
    scanRepairTargets: async () => { throw new Error('unused'); },
    applyRepair: () => new Promise(resolve => { finish = resolve; }), log, errMsg: String,
  });
  const ask = (requestId: string, userId = 'u') => handlers.request_repair_result({ type: 'request_repair_result', requestId }, { ...ctx, userId });

  const running = handlers.apply_repair({ type: 'apply_repair', requestId: 'r1', options: OPTIONS }, ctx);
  await ask('r1');
  expect(sent).toEqual([]);
  finish(RESULT);
  await running;
  await ask('r1');
  expect(sent).toEqual([{ type: 'repair_apply_result', result: RESULT }, { type: 'repair_apply_result', result: RESULT }]);
  await ask('r2');
  await ask('r1', 'someone-else');
  expect(sent.slice(2)).toMatchObject([{ error: expect.stringContaining('did not start or was interrupted') }, { error: expect.stringContaining('did not start or was interrupted') }]);
});

test('refusals and repeated results stay in the tab that asked, and the result of a repair does not', async () => {
  const sent: unknown[][] = [];
  const log = { info() {}, warn() {}, error() {} };
  const tab = (frontendSessionId: string) => ({ userId: 'u', frontendSessionId, send: (msg: BackendToFrontend, _user: string, session?: string) => { sent.push([msg.type, session]); }, log, errMsg: String });
  let finish = (_: RepairApplyResult): void => {};
  const handlers = createRepairHandlers({
    assetUploadsInFlightRef: { current: 0 }, repairInFlightByUser: new Set(),
    scanRepairTargets: async () => { throw new Error('unused'); },
    applyRepair: () => new Promise(resolve => { finish = resolve; }), log, errMsg: String,
  });
  const running = handlers.apply_repair({ type: 'apply_repair', requestId: 'r1', options: OPTIONS }, tab('a'));
  await handlers.apply_repair({ type: 'apply_repair', requestId: 'r2', options: OPTIONS }, tab('b'));
  finish(RESULT);
  await running;
  await handlers.request_repair_result({ type: 'request_repair_result', requestId: 'r1' }, tab('a'));
  expect(sent).toEqual([['repair_apply_result', 'b'], ['repair_apply_result', undefined], ['repair_apply_result', 'a']]);
});
