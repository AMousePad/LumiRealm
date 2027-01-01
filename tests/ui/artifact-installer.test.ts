import { afterEach, describe, expect, test } from 'bun:test';
import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import { createArtifactInstaller } from '../../src/ui/artifact-installer.js';
import { setupHostServices } from '../../src/host-services/client.js';
import type { BackendToFrontend, FrontendToBackend } from '../../src/types/messages.js';

type Call = { operation: string; input: Record<string, unknown> };
const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {} };
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; });

function setup(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const sent: FrontendToBackend[] = [];
  let receive: (raw: unknown) => void = () => {};
  dispose = setupHostServices({
    onBackendMessage(handler: (raw: unknown) => void) { receive = handler; return () => {}; },
    sendToBackend(raw: unknown) {
      const { requestId, operation, input } = raw as Call & { requestId: string };
      calls.push({ operation, input });
      queueMicrotask(() => {
        try { receive({ type: 'host_service_reply', requestId, ok: true, value: answer({ operation, input }) }); }
        catch (error) { receive({ type: 'host_service_reply', requestId, ok: false, error: (error as Error).message }); }
      });
    },
  } as unknown as SpindleFrontendContext);
  const handle = createArtifactInstaller({ sendToBackend: msg => sent.push(msg), log });
  return { calls, sent, handle };
}
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5));
const row = (id: string, scope: string, scopeId: string | null, moduleId?: string) =>
  ({ id, scope, scope_id: scopeId, script_id: id, metadata: moduleId ? { _risu: { module_id: moduleId } } : {} });

describe('artifact installer', () => {
  test('leaves messages for the UI alone', () => {
    const { handle } = setup(() => null);
    expect(handle({ type: 'cards_updated', cards: [] })).toBe(false);
  });

  test('answers repair row deletion without any settings view', async () => {
    const { handle, sent, calls } = setup(({ input }) => (input['ids'] as string[]).length);
    expect(handle({ type: 'delete_repair_regex_rows', requestId: 'r1', ids: ['a', 'b'] })).toBe(true);
    await settle();
    expect(calls).toEqual([{ operation: 'regex.delete', input: { ids: ['a', 'b'] } }]);
    expect(sent).toEqual([{ type: 'repair_regex_rows_deleted', requestId: 'r1', deleted: 2, ok: true }]);
  });

  test('reports a failed repair row deletion', async () => {
    const { handle, sent } = setup(() => { throw new Error('offline'); });
    handle({ type: 'delete_repair_regex_rows', requestId: 'r2', ids: ['a'] });
    await settle();
    expect(sent).toMatchObject([{ type: 'repair_regex_rows_deleted', requestId: 'r2', ok: false }]);
  });

  test('keeps previous module tracking when backend ownership was incomplete', async () => {
    const { handle, sent, calls } = setup(() => null);
    handle({ type: 'install_module_artifacts', characterId: 'c', moduleId: 'm', regexScripts: [], cleanupStale: false, requestId: 'q' });
    await settle();
    expect(calls).toEqual([]);
    expect(sent).toEqual([{ type: 'module_artifacts_installed', requestId: 'q', characterId: 'c', moduleId: 'm', worldBookId: null, regexScriptIds: [], ok: false, cleanupCompleted: true }]);
  });

  test('uninstall unlinks the book before deleting it and removes every row of the module in scope', async () => {
    const { handle, sent, calls } = setup(({ operation, input }) => {
      if (operation === 'character.get') return { world_book_ids: ['keep', 'book'] };
      if (operation === 'regex.list') return { data: [row('r1', 'character', 'c', 'm'), row('r2', 'character', 'c', 'other')], total: 2 };
      if (operation === 'regex.delete') return (input['ids'] as string[]).length;
      return null;
    });
    handle({ type: 'uninstall_module_artifacts', characterId: 'c', moduleId: 'm', worldBookId: 'book', regexScriptIds: ['tracked'] });
    await settle();
    expect(calls.map(call => call.operation)).toEqual(['character.get', 'character.linkBooks', 'worldbook.delete', 'regex.list', 'regex.delete']);
    expect(calls[1]!.input).toEqual({ id: 'c', worldBookIds: ['keep'] });
    expect(calls[4]!.input).toEqual({ ids: ['tracked', 'r1'] });
    expect(sent).toEqual([{ type: 'module_artifacts_uninstalled', characterId: 'c', moduleId: 'm', ok: true } as FrontendToBackend]);
  });

  test('rows that another tab deleted first do not fail a job', async () => {
    const { handle, sent } = setup(({ operation }) => {
      if (operation === 'regex.list') return { data: [row('r1', 'character', 'c', 'm')], total: 1 };
      return 0;
    });
    handle({ type: 'uninstall_module_artifacts', characterId: 'c', moduleId: 'm', worldBookId: null, regexScriptIds: ['r1'] });
    await settle();
    expect(sent).toMatchObject([{ type: 'module_artifacts_uninstalled', ok: true }]);
  });

  test('character cleanup removes its regex rows and continues past a failing book', async () => {
    const { handle, calls } = setup(({ operation, input }) => {
      if (operation === 'regex.list') return { data: [row('r1', 'character', 'c')], total: 1 };
      if (operation === 'worldbook.delete' && input['id'] === 'bad') throw new Error('gone');
      return 1;
    });
    handle({ type: 'cleanup_character_artifacts', characterId: 'c', worldBookIds: ['bad', 'good'] } as BackendToFrontend);
    await settle();
    expect(calls.filter(call => call.operation === 'worldbook.delete').map(call => call.input['id'])).toEqual(['bad', 'good']);
  });
});
