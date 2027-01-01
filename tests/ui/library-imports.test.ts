import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { LibraryOptions } from '../../src/ui/library/index.js';
import { currentTask, finishTask, startTask } from '../../src/ui/busy.js';
import type { BackendToFrontend } from '../../src/types/messages.js';
import { browser, button, card, closeBrowser, mount, openBrowser, picker, quietLog, region, tab, tick, type Mounted } from './library-dom.js';

interface Options {
  metadata: Record<string, string>;
  onProgress(sent: number, total: number): void;
  onSuccess(): void;
  onError(err: unknown): void;
  onShouldRetry(err: unknown, attempt: number, options: unknown): boolean;
}

class FakeDetailedError extends Error {
  constructor(readonly originalRequest: { getMethod(): string }, readonly originalResponse: { getStatus(): number; getHeader(name: string): string | null }) { super('tus: invalid or missing offset value'); }
}

const uploads: FakeUpload[] = [];
let previous: { uploadUrl: string; urlStorageKey: string }[] = [];
let lookup: () => Promise<unknown> = async () => {};
const saved: { uploadUrl: string; urlStorageKey: string }[] = [];

class FakeUpload {
  url: string | null = null;
  started = false;
  aborted: boolean[] = [];
  resumed: unknown = null;
  constructor(readonly file: File, readonly options: Options) { uploads.push(this); }
  async findPreviousUploads(): Promise<unknown[]> { await lookup(); return previous; }
  resumeFromPreviousUpload(upload: unknown): void { this.resumed = upload; }
  start(): void { this.started = true; }
  async abort(terminate?: boolean): Promise<void> { this.aborted.push(terminate === true); }
}

mock.module('tus-js-client', () => ({
  Upload: FakeUpload,
  DetailedError: FakeDetailedError,
  defaultOptions: {
    onShouldRetry: () => true,
    urlStorage: {
      findAllUploads: async () => [...saved],
      removeUpload: async (key: string) => { saved.splice(saved.findIndex(item => item.urlStorageKey === key), 1); },
    },
  },
}));

const { mountLibrary } = await import('../../src/ui/library/index.js');
const { setupImportOverlay } = await import('../../src/ui/import-overlay.js');

const URL_1 = '/api/v1/spindle-uploads/upload-1/';
let lib: Mounted;
let overlay: ReturnType<typeof setupImportOverlay>;

function build(options: Partial<LibraryOptions> = {}): void {
  overlay = setupImportOverlay(quietLog, () => {});
  lib = mount(mountLibrary, {
    onImportStart: (name, cancel, bytes) => overlay.notifyImportStart(name, 'drawer', cancel, bytes),
    onModuleImportStart: (name, cancel, bytes) => overlay.notifyImportStart(name, 'module', cancel, bytes),
    onUploadProgress: overlay.setUploadProgress,
    onImportId: overlay.setImportId,
    onImportError: overlay.notifyImportError,
    ...options,
  });
}

beforeEach(() => {
  uploads.length = 0;
  saved.length = 0;
  previous = [];
  lookup = async () => {};
  openBrowser();
  build();
});
afterEach(() => { restoreTimeouts(); overlay.destroy(); lib.panel.destroy(); closeBrowser(); });

const realTimers = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
const restoreTimeouts = (): void => { globalThis.setTimeout = realTimers.set; globalThis.clearTimeout = realTimers.clear; };

/** Holds back long timers so a test can run the pending ones of a given delay. */
function fakeTimeouts(): { fire(ms: number): void; count(ms: number): number } {
  const held = new Map<unknown, { ms: number; run: () => void }>();
  const pending = (ms: number) => [...held].filter(([, timer]) => timer.ms === ms);
  globalThis.setTimeout = ((run: () => void, ms = 0) => {
    if (ms < 10_000) return realTimers.set(run, ms);
    const id = {};
    held.set(id, { ms, run });
    return id;
  }) as never;
  globalThis.clearTimeout = ((id: unknown) => { if (!held.delete(id)) realTimers.clear(id as never); }) as never;
  return {
    fire(ms) {
      const due = pending(ms);
      expect(due.length).toBeGreaterThan(0);
      for (const [id, timer] of due) { held.delete(id); timer.run(); }
    },
    count: ms => pending(ms).length,
  };
}

/** Same order as the extension: the progress window first, then the library. */
function push(msg: BackendToFrontend): void {
  overlay.handleBackendMessage(msg);
  lib.push(msg);
}
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role=dialog][aria-label="Operation progress"]')!;
const status = (name: string): string => [...region(name).children].at(-1)!.textContent!;
const fileInput = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input[type=file]')!;
const fileOf = (name: string, text = 'test'): File => new File([text], name);

async function choose(label: string, file: File): Promise<void> {
  button(label, lib.root).click();
  const input = fileInput();
  Object.defineProperty(input, 'files', { value: { item: () => file } });
  input.dispatchEvent(new browser.Event('change') as never);
  await tick();
}
async function upload(label: string, file: File): Promise<FakeUpload> {
  await choose(label, file);
  const current = uploads.at(-1)!;
  expect(current.started).toBe(true);
  return current;
}
function finishUpload(current: FakeUpload): void {
  current.url = URL_1;
  current.options.onSuccess();
}

const KINDS = [
  { kind: 'Character card', label: 'Import card', busy: 'Importing…', file: 'a.charx', request: 'import_card_from_upload' },
  { kind: 'Module', label: 'Import module', busy: 'Importing module…', file: 'a.risum', request: 'process_module_from_upload' },
  { kind: 'Preset', label: 'Import preset', busy: 'Importing preset…', file: 'a.risup', request: 'import_card_from_upload' },
] as const;

describe.each([...KINDS])('$kind upload', ({ kind, label, busy, file, request }) => {
  test('uploads, hands over to the backend and stays busy until it answers', async () => {
    const current = await upload(label, fileOf(file));
    expect(currentTask()).toMatchObject({ id: 'import', label: file });
    expect(button(busy, lib.root).getAttribute('aria-busy')).toBe('true');
    current.options.onProgress(2, 4);
    expect(status(kind)).toBe(`Uploading ${file}… (50%)`);
    expect(dialog().querySelector('[role=progressbar]')!.getAttribute('aria-valuenow')).toBe('50');
    finishUpload(current);
    expect(lib.sent.filter(msg => msg.type === request) as unknown[]).toEqual([{ type: request, uploadId: 'upload-1', fileName: file }]);
    push({ type: 'modules_pushed', modules: [] });
    push({ type: 'import_progress', phase: 'translating', message: 'Translating…', fraction: 0.3 });
    expect(button(busy, lib.root).disabled).toBe(true);
    push({ type: 'import_progress', phase: 'done', message: 'Imported A', fraction: 1 });
    expect(button(label, lib.root).disabled).toBe(false);
    expect(status(kind)).toBe('Imported A');
    expect(currentTask()).toBeNull();
  });

  test('resumes an earlier upload of the same file', async () => {
    previous = [{ uploadUrl: URL_1, urlStorageKey: 'k' }];
    expect((await upload(label, fileOf(file))).resumed).toBe(previous[0]!);
  });

  test('starts over when the earlier upload cannot be looked up', async () => {
    lookup = async () => { throw new Error('storage blocked'); };
    expect((await upload(label, fileOf(file))).resumed).toBeNull();
  });

  test('gives up on a broken resume, clears the record and says what to do', async () => {
    const current = await upload(label, fileOf(file));
    current.url = URL_1;
    saved.push({ uploadUrl: URL_1, urlStorageKey: 'k' }, { uploadUrl: 'other', urlStorageKey: 'o' });
    const broken = new FakeDetailedError({ getMethod: () => 'HEAD' }, { getStatus: () => 200, getHeader: () => null });
    expect(current.options.onShouldRetry(broken, 0, {})).toBe(false);
    expect(current.options.onShouldRetry(new Error('offline'), 0, {})).toBe(true);
    current.options.onError(broken);
    await tick();
    expect(saved).toEqual([{ uploadUrl: 'other', urlStorageKey: 'o' }]);
    const text = 'The server cannot resume this upload. Select the file again to restart from the beginning.';
    expect(status(kind)).toBe(text);
    expect(dialog().textContent).toContain(text);
    expect(button(label, lib.root).disabled).toBe(false);
  });

  test('messages from another tab cannot touch a file that is still uploading', async () => {
    const current = await upload(label, fileOf(file));
    current.options.onProgress(2, 4);
    for (const phase of ['translating', 'done', 'error'] as const) push({ type: 'import_progress', phase, message: 'Foreign', fraction: null });
    expect(currentTask()?.id).toBe('import');
    expect(button(busy, lib.root).disabled).toBe(true);
    expect(status(kind)).toBe(`Uploading ${file}… (50%)`);
    expect(dialog().textContent).not.toContain('Foreign');
    expect(button('Cancel', dialog()).hidden).toBe(false);
  });

  test('after the upload only progress with its own id, or without one, counts', async () => {
    finishUpload(await upload(label, fileOf(file)));
    const { uploadId } = lib.messages(request)[0]!;
    for (const phase of ['translating', 'done', 'error'] as const) push({ type: 'import_progress', importId: 'other-tab', phase, message: 'Foreign', fraction: null });
    expect(currentTask()?.id).toBe('import');
    expect(status(kind)).toBe('Processing on server…');
    expect(dialog().textContent).not.toContain('Foreign');
    push({ type: 'import_progress', importId: uploadId, phase: 'done', message: 'Imported A', fraction: 1 });
    expect(currentTask()).toBeNull();
    expect(status(kind)).toBe('Imported A');
  });

  test('no answer after the upload can be dismissed, and a late answer is still shown', async () => {
    const timers = fakeTimeouts();
    finishUpload(await upload(label, fileOf(file)));
    timers.fire(60_000);
    expect(dialog().textContent).toContain('The server has not answered. The import may still finish.');
    expect(dialog().textContent).not.toMatch(/cancelled/i);
    expect(currentTask()?.id).toBe('import');
    button('Dismiss', dialog()).click();
    await tick();
    expect(currentTask()).toBeNull();
    expect(dialog().hidden).toBe(true);
    expect(button(label, lib.root).disabled).toBe(false);
    expect(status(kind)).toBe('Stopped waiting for the server. The import may still finish.');
    push({ type: 'import_progress', phase: 'done', message: 'Imported A', fraction: 1 });
    expect(status(kind)).toBe('Imported A');
  });

  test('cancel during the upload never sends a DELETE and forgets the saved upload', async () => {
    const current = await upload(label, fileOf(file));
    current.url = URL_1;
    saved.push({ uploadUrl: URL_1, urlStorageKey: 'k' });
    button('Cancel', dialog()).click();
    await tick();
    expect(current.aborted).toEqual([false]);
    expect(saved).toEqual([]);
    current.options.onSuccess();
    current.options.onError(new Error('late'));
    expect(lib.messages(request)).toEqual([]);
    if (kind === 'Module') {
      expect(lib.messages('cancel_module_import')).toEqual([{ type: 'cancel_module_import', uploadId: 'upload-1', stagedUpload: true }]);
      expect(dialog().textContent).toContain('Cancelling');
      expect(button(busy, lib.root).disabled).toBe(true);
      push({ type: 'import_progress', phase: 'done', message: 'Module import cancelled', fraction: null, cancelled: true });
      expect(dialog().textContent).toContain('Cancelled');
    } else {
      expect(lib.messages('cancel_module_import')).toEqual([]);
      expect(dialog().hidden).toBe(true);
    }
    expect(status(kind)).toBe('Import cancelled.');
    expect(currentTask()).toBeNull();
    expect(button(label, lib.root).disabled).toBe(false);
  });

  test('cancel before the upload exists ends it at once', async () => {
    let release = (): void => {};
    lookup = () => new Promise<void>(resolve => { release = resolve; });
    await choose(label, fileOf(file));
    button('Cancel', dialog()).click();
    release();
    await tick();
    expect(uploads[0]!.started).toBe(false);
    expect(dialog().hidden).toBe(true);
    expect(currentTask()).toBeNull();
    expect(lib.messages('cancel_module_import')).toEqual([]);
  });

  test('a finished upload no longer offers the local cancel', async () => {
    const current = await upload(label, fileOf(file));
    expect(button('Cancel', dialog()).hidden).toBe(false);
    // Every byte can be on the wire before the host confirms it.
    current.options.onProgress(4, 4);
    expect(button('Cancel', dialog()).hidden).toBe(false);
    finishUpload(current);
    expect(button('Cancel', dialog()).hidden).toBe(true);
    expect(currentTask()?.id).toBe('import');
  });

  test('another task taken while picking leaves a clear status instead of an endless upload', async () => {
    button(label, lib.root).click();
    const input = fileInput();
    Object.defineProperty(input, 'files', { value: { item: () => fileOf(file) } });
    startTask({ id: 'x', kind: 'module', label: 'Deleting module' });
    input.dispatchEvent(new browser.Event('change') as never);
    await tick();
    expect(uploads).toEqual([]);
    expect(status(kind)).toBe('Nothing was imported. Wait for "Deleting module" to finish.');
    finishTask('x');
    expect(button(label, lib.root).disabled).toBe(false);
  });

  test('shows the detail of a failure', async () => {
    finishUpload(await upload(label, fileOf(file)));
    push({ type: 'import_progress', phase: 'error', message: 'Import failed', error: 'Bad archive', fraction: null });
    push({ type: 'error', message: 'Module decode/save failed: Bad archive' });
    expect(status(kind)).toBe('Bad archive');
    expect(lib.root.querySelector('[role=alert]')).toBeNull();
  });

  test('reports a missing upload id', async () => {
    (await upload(label, fileOf(file))).options.onSuccess();
    expect(status(kind)).toBe('Upload finished but no id was returned');
    expect(currentTask()).toBeNull();
  });

  test('teardown stops the upload and removes the file input', async () => {
    const current = await upload(label, fileOf(file));
    lib.panel.destroy();
    expect(current.aborted).toEqual([false]);
    current.options.onSuccess();
    expect(lib.messages(request)).toEqual([]);
  });
});

describe('file pickers', () => {
  test('accept the right types and do nothing when cancelled', async () => {
    const accepts: Record<string, string> = {};
    for (const label of ['Import card', 'Import module', 'Import preset', 'Import lorebook', 'Import regex']) {
      button(label, lib.root).click();
      accepts[label] = fileInput().accept;
      fileInput().dispatchEvent(new browser.Event('cancel') as never);
      await tick();
      expect(fileInput()).toBeNull();
    }
    expect(accepts).toEqual({
      'Import card': '.charx,.png,.json,.jpg,.jpeg,.risup,.risupreset',
      'Import module': '.risum,.charx',
      'Import preset': '.risup,.risupreset,.json',
      'Import lorebook': '.json,.lorebook,application/json',
      'Import regex': '.json,.lorebook,application/json',
    });
    expect(currentTask()).toBeNull();
  });

  test('show a failure to open', async () => {
    const click = spyOn(browser.HTMLInputElement.prototype, 'click').mockImplementation(() => { throw new Error('blocked'); });
    button('Import card', lib.root).click();
    await tick();
    click.mockRestore();
    expect(fileInput()).toBeNull();
    expect(status('Character card')).toBe('File pick failed: blocked');
  });

  test('are removed on teardown', () => {
    button('Import card', lib.root).click();
    lib.panel.destroy();
    expect(fileInput()).toBeNull();
  });
});

test('only .risum modules ask for chunked reading', async () => {
  expect((await upload('Import module', fileOf('A.RISUM'))).options.metadata).toEqual({ filename: 'A.RISUM', extension: 'lumirealm', spindle_read_mode: 'chunked' });
  button('Cancel', dialog()).click();
  expect((await upload('Import module', fileOf('a.charx'))).options.metadata).toEqual({ filename: 'a.charx', extension: 'lumirealm' });
});

test('a module import can be cancelled again once the backend allows it', async () => {
  finishUpload(await upload('Import module', fileOf('a.risum')));
  push({ type: 'import_progress', phase: 'uploading_assets', message: '64/128', fraction: 0.6, cancellable: true });
  button('Cancel', dialog()).click();
  expect(lib.messages('cancel_module_import')).toEqual([{ type: 'cancel_module_import', uploadId: 'upload-1' }]);
  expect(button('Importing module…', lib.root).disabled).toBe(true);
  expect(currentTask()?.id).toBe('import');
});

describe('preset label translation', () => {
  const CONNECTIONS: BackendToFrontend = { type: 'connections_list_pushed', connections: [
    { id: 'conn-1', name: 'Cheap Local', provider: 'a', model: 'small', is_default: false },
    { id: 'conn-2', name: 'Main', provider: 'b', model: 'large', is_default: true },
  ] };
  const optIn = (): HTMLInputElement => region('Preset').querySelector<HTMLInputElement>('[role=switch]')!;

  test('asks for connections when the section opens, and never again once it has them', () => {
    expect(lib.messages('request_connections_list')).toHaveLength(0);
    button('Import file', lib.root).click();
    expect(lib.messages('request_connections_list')).toHaveLength(1);
    push(CONNECTIONS);
    tab('Characters', lib.root).click();
    tab('Import', lib.root).click();
    expect(lib.messages('request_connections_list')).toHaveLength(1);
  });

  test('stays off without connections and says why', () => {
    expect(optIn().disabled).toBe(true);
    expect(region('Preset').textContent).toContain('Loading connections…');
    push({ type: 'connections_list_pushed', connections: [] });
    expect(optIn().disabled).toBe(true);
    expect(region('Preset').textContent).toContain('No connections. Set one up in Lumi');
    expect(region('Preset').textContent).not.toContain('Loading connections…');
  });

  test('says when the connections could not be read, and asks again the next time', () => {
    button('Import file', lib.root).click();
    push({ type: 'connections_list_pushed', connections: [], error: 'permission denied' });
    expect(region('Preset').textContent).toContain('Connections could not be loaded: permission denied');
    tab('Characters', lib.root).click();
    tab('Import', lib.root).click();
    expect(lib.messages('request_connections_list')).toHaveLength(2);
    push(CONNECTIONS);
    expect(optIn().disabled).toBe(false);
  });

  test('sends nothing extra when off', async () => {
    push(CONNECTIONS);
    expect(optIn().checked).toBe(false);
    finishUpload(await upload('Import preset', fileOf('a.risup')));
    expect('presetLabelTranslation' in lib.messages('import_card_from_upload')[0]!).toBe(false);
  });

  test('names the default connection, or the picked one, which survives a new list', async () => {
    push(CONNECTIONS);
    optIn().click();
    const select = picker(region('Preset'));
    expect(select.trigger.textContent).toBe('Main');
    expect(select.trigger.disabled).toBe(false);
    select.pick('conn-1');
    push(CONNECTIONS);
    expect(select.trigger.textContent).toBe('Cheap Local');
    finishUpload(await upload('Import preset', fileOf('a.risup')));
    expect(lib.messages('import_card_from_upload')[0]).toMatchObject({ presetLabelTranslation: { connectionId: 'conn-1' } });
  });
});

describe('lorebook and regex imports', () => {
  test('a lorebook holds the lock until its own result', async () => {
    await choose('Import lorebook', fileOf('world.json', '{"a":1}'));
    expect(lib.messages('import_lorebook')).toEqual([{ type: 'import_lorebook', characterId: null, json: '{"a":1}', filename: 'world.json' }]);
    expect(currentTask()).toMatchObject({ kind: 'import', label: 'world.json' });
    expect(button('Importing lorebook…', lib.root).disabled).toBe(true);
    expect(button('Import card', lib.root).title).toBe('Wait for the import of "world.json" to finish.');
    push({ type: 'lorebook_import_result', characterId: 'c1', ok: true, written: 9, dropped: 0 });
    expect(currentTask()).not.toBeNull();
    push({ type: 'lorebook_import_result', characterId: null, ok: true, written: 1, dropped: 2, worldBookName: 'World' });
    expect(status('Lorebook')).toBe('Imported 1 entry as "World" (2 dropped). Attach via Lumiverse to use.');
    expect(currentTask()).toBeNull();
  });

  test('regex goes to the chosen target, which survives pushes and uses translated names', async () => {
    const select = picker(region('Regex scripts'));
    expect(select.trigger.textContent).toBe('Global (all chats)');
    push({ type: 'cards_updated', cards: [card('c1', '이름', { translated_character_name: 'Name' })] });
    select.pick('c1');
    push({ type: 'cards_updated', cards: [card('c2', 'Other'), card('c1', '이름', { translated_character_name: 'Name' })] });
    expect(select.trigger.textContent).toBe('Name');
    await choose('Import regex', fileOf('rules.json', '[]'));
    expect(lib.messages('import_regex')[0]).toMatchObject({ characterId: 'c1', filename: 'rules.json' });
    const scripts = [{}, {}, {}] as never;
    push({ type: 'standalone_regex_install', ok: true, scripts, parsed: 4, dropped: 1, folder: 'rules', characterId: 'c1' });
    expect(status('Regex scripts')).toBe('Installed 3 rules for "Name" in folder "rules". 1 rule needs Risu at runtime and was left out.');
    expect(currentTask()).toBeNull();
    push({ type: 'cards_updated', cards: [] });
    expect(select.trigger.textContent).toBe('Global (all chats)');
  });

  test('a large file stalls out, holds off foreign results and sends nothing afterwards', async () => {
    const timers = fakeTimeouts();
    await choose('Import lorebook', fileOf('big.json', 'x'.repeat(1_100_000)));
    const current = uploads.at(-1)!;
    expect(current.started).toBe(true);
    expect(timers.count(120_000)).toBe(1);
    const clear = spyOn(globalThis, 'clearTimeout');
    current.options.onProgress(10, 100);
    expect(clear).toHaveBeenCalledTimes(1);
    clear.mockRestore();
    expect(timers.count(120_000)).toBe(1);
    push({ type: 'lorebook_import_result', characterId: null, ok: true, written: 1, dropped: 0 });
    expect(currentTask()).toMatchObject({ label: 'big.json' });
    expect(status('Lorebook')).toStartWith('Importing "big.json"');
    timers.fire(120_000);
    expect(status('Lorebook')).toBe('The upload stalled, so nothing was imported. Try again.');
    expect(current.aborted).toEqual([false]);
    expect(currentTask()).toBeNull();
    finishUpload(current);
    await tick();
    expect(lib.messages('import_text_from_upload')).toEqual([]);
  });

  test('a large file that arrives waits for the answer', async () => {
    const timers = fakeTimeouts();
    await choose('Import regex', fileOf('big.json', 'x'.repeat(1_100_000)));
    finishUpload(uploads.at(-1)!);
    await tick();
    expect(lib.messages('import_text_from_upload')).toMatchObject([{ uploadId: 'upload-1', kind: 'regex' }]);
    timers.fire(120_000);
    expect(status('Regex scripts')).toStartWith('The server did not answer.');
    expect(currentTask()).toBeNull();
  });

  test('no installed rules is a failure', async () => {
    await choose('Import regex', fileOf('rules.json', '[]'));
    push({ type: 'standalone_regex_install', ok: true, scripts: [], parsed: 0, dropped: 0, folder: 'rules', characterId: null });
    expect(status('Regex scripts')).toBe('Import failed.');
    expect(currentTask()).toBeNull();
  });
});
