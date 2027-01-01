import { afterEach, beforeEach, expect, test } from 'bun:test';
import { setupImportOverlay, type ImportOverlayHandle } from '../../src/ui/import-overlay.js';
import { currentTask, finishTask, startTask } from '../../src/ui/busy.js';
import type { BackendToFrontend } from '../../src/types/messages.js';
import { button, closeBrowser, openBrowser, quietLog, tick } from './library-dom.js';

let overlay: ImportOverlayHandle;
const sent: unknown[] = [];

beforeEach(() => {
  openBrowser();
  sent.length = 0;
  overlay = setupImportOverlay(quietLog, message => sent.push(message));
});
afterEach(() => { overlay.destroy(); closeBrowser(); });

const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role=dialog][aria-label="Operation progress"]')!;
const bar = (): string | null => dialog().querySelector('[role=progressbar]')!.getAttribute('aria-valuenow');
const title = (): string => dialog().querySelector('strong')!.textContent!;
const progress = (phase: Extract<BackendToFrontend, { type: 'import_progress' }>['phase'], more: object = {}): void =>
  overlay.handleBackendMessage({ type: 'import_progress', phase, message: '', fraction: null, ...more });
const operation = (operationId: string, phase: 'started' | 'progress' | 'done' | 'error', more: object = {}): void =>
  overlay.handleBackendMessage({ type: 'operation_progress', operationId, phase, title: operationId, message: '', fraction: null, ...more });
const askConsent = (requestId = 'ask'): void => overlay.handleBackendMessage({
  type: 'consent_prompt', requestId, title: 'Low-level access', message: 'Line one\nLine two', confirmLabel: 'Grant', cancelLabel: 'Decline',
});

test('is a polite, non-modal dialog that starts hidden', () => {
  expect(dialog().hidden).toBe(true);
  expect(dialog().getAttribute('aria-live')).toBe('polite');
  expect(dialog().hasAttribute('aria-modal')).toBe(false);
});

test.each([
  ['progress', () => progress('decoding')],
  ['an error', () => progress('error', { error: 'Broken' })],
  ['a consent request', () => askConsent()],
])('a finished import does not hide %s that follows it', async (_name, next) => {
  overlay.notifyImportStart('First', 'drawer');
  progress('done', { fraction: 1 });
  next();
  await tick(1300);
  expect(dialog().hidden).toBe(false);
});

test('finished imports close by themselves', async () => {
  overlay.notifyImportStart('First', 'drawer');
  progress('done', { fraction: 1 });
  expect(bar()).toBe('100');
  await tick(1300);
  expect(dialog().hidden).toBe(true);
});

test('keeps the bar when minimized and expands for errors', () => {
  expect(overlay.notifyImportStart('Example', 'module')).toBe(true);
  expect(overlay.notifyImportStart('Duplicate', 'drawer')).toBe(false);
  overlay.setUploadProgress(25, 100);
  expect(bar()).toBe('25');
  expect(dialog().textContent).toContain('Sent 25 B of 100 B…');
  button('Minimize').click();
  expect(button('Expand').getAttribute('aria-expanded')).toBe('false');
  expect(bar()).toBe('25');
  overlay.notifyImportError('Upload failed');
  expect(button('Minimize').getAttribute('aria-expanded')).toBe('true');
  expect(dialog().textContent).toContain('Upload failed');
  expect(button('Dismiss').hidden).toBe(false);
  expect(currentTask()).toBeNull();
});

test('background work waits for the import and its error', () => {
  overlay.notifyImportStart('Example', 'module');
  overlay.handleBackendMessage({ type: 'error', message: 'Unrelated failure' });
  operation('Cleanup', 'started');
  operation('Cleanup', 'error', { error: 'Cleanup failed' });
  expect(title()).toBe('Importing Example');
  expect(currentTask()?.id).toBe('import');
  overlay.notifyImportError('Import failed');
  operation('Later', 'started');
  operation('Later', 'progress');
  expect(title()).toBe('Importing Example');
  expect(dialog().textContent).toContain('Import failed');
  button('Dismiss').click();
  expect(title()).toBe('Cleanup');
  expect(dialog().textContent).toContain('Cleanup failed');
  button('Dismiss').click();
  expect(title()).toBe('Later');
  expect(button('Dismiss').hidden).toBe(true);
});

test('a queued result still releases its own lock', () => {
  askConsent();
  startTask({ id: 'op', kind: 'module', label: 'Deleting module' });
  operation('op', 'done');
  expect(currentTask()).toBeNull();
  expect(title()).toBe('Low-level access');
});

test('progress after an undismissed error starts clean', () => {
  overlay.notifyImportStart('Example', 'drawer');
  progress('error', { error: 'Broken' });
  progress('decoding', { message: 'Reading' });
  expect(button('Dismiss').hidden).toBe(true);
  expect(dialog().textContent).not.toContain('Broken');
  expect(dialog().dataset['tone']).toBe('busy');
});

test('consent is answered once and shown in full', () => {
  overlay.notifyImportStart('Example', 'drawer');
  button('Minimize').click();
  askConsent();
  expect(button('Minimize').getAttribute('aria-expanded')).toBe('true');
  expect(dialog().textContent).toContain('Line one\nLine two');
  const grant = button('Grant');
  grant.click();
  grant.click();
  expect(sent).toEqual([{ type: 'consent_response', requestId: 'ask', confirmed: true }]);
  expect(dialog().hidden).toBe(false);
  expect(title()).toBe('Importing Example');
});

test('consent outside an import closes once answered', () => {
  askConsent();
  button('Decline').click();
  expect(sent).toEqual([{ type: 'consent_response', requestId: 'ask', confirmed: false }]);
  expect(dialog().hidden).toBe(true);
});

test('cancel frees the lock, late upload progress cannot reopen, and an open consent does not block later work', () => {
  let cancelled = 0;
  overlay.notifyImportStart('Example', 'drawer', () => { cancelled++; });
  askConsent();
  button('Cancel').click();
  overlay.setUploadProgress(30, 100);
  expect(cancelled).toBe(1);
  expect(currentTask()).toBeNull();
  expect(dialog().hidden).toBe(true);
  expect(sent).toEqual([]);
  operation('Cleanup', 'started');
  expect(title()).toBe('Cleanup');
});

test('cancel disappears once the upload is complete and returns only when the backend allows it', () => {
  overlay.notifyImportStart('Example', 'module', () => true);
  overlay.setUploadProgress(99, 100);
  expect(button('Cancel').hidden).toBe(false);
  overlay.setUploadProgress(100, 100);
  expect(button('Cancel').hidden).toBe(true);
  progress('translating');
  expect(button('Cancel').hidden).toBe(true);
  progress('uploading_assets', { cancellable: true });
  expect(button('Cancel').hidden).toBe(false);
  button('Cancel').click();
  expect(dialog().textContent).toContain('Cancelling');
  expect(currentTask()?.id).toBe('import');
  progress('done', { cancelled: true });
  expect(dialog().textContent).toContain('Cancelled');
  expect(bar()).toBe('0');
  expect(currentTask()).toBeNull();
});

test('a foreign download result cannot end an upload', () => {
  overlay.notifyImportStart('Example', 'drawer', () => {}, 100);
  overlay.handleBackendMessage({ type: 'realm_download_started', requestId: 'r', id: 'x', ok: false, error: 'Gone' });
  overlay.handleBackendMessage({ type: 'realm_download_started', requestId: 'r', id: 'x', ok: true, fileName: 'other.charx' });
  expect(currentTask()?.id).toBe('import');
  expect(title()).toBe('Importing Example');
});

test('saving drops the cancel for good', () => {
  overlay.notifyImportStart('Example', 'module', () => true);
  progress('saving_payload', { cancellable: false });
  progress('uploading_assets', { cancellable: true });
  expect(button('Cancel').hidden).toBe(true);
});

test('realm downloads name the file, except for placeholder names', () => {
  overlay.notifyImportStart('Nice card', 'realm');
  const started = { type: 'realm_download_started', requestId: 'r', id: 'x', ok: true } as const;
  overlay.handleBackendMessage({ ...started, fileName: 'realm-0a1b.charx' });
  expect(title()).toBe('Importing Nice card');
  overlay.handleBackendMessage({ ...started, fileName: 'real.charx' });
  expect(title()).toBe('Importing real.charx');
  overlay.handleBackendMessage({ ...started, ok: false, error: 'Gone' });
  expect(dialog().textContent).toContain('Gone');
  expect(currentTask()).toBeNull();
});

test('an operation covered by an import comes back afterwards', async () => {
  operation('Cleanup', 'started');
  overlay.notifyImportStart('Example', 'drawer');
  expect(title()).toBe('Importing Example');
  progress('done', { fraction: 1 });
  await tick(1300);
  expect(title()).toBe('Cleanup');
});

test('teardown cancels its import but leaves a lock it does not own', () => {
  let cancelled = 0;
  overlay.notifyImportStart('Example', 'drawer', () => { cancelled++; });
  overlay.destroy();
  expect(cancelled).toBe(1);
  expect(currentTask()).toBeNull();
  expect(dialog()).toBeNull();
  const other = setupImportOverlay(quietLog, () => {});
  startTask({ id: 'repair', kind: 'repair', label: 'Repair' });
  other.destroy();
  expect(currentTask()?.id).toBe('repair');
  finishTask('repair');
});

const rasterize = (): void => overlay.handleBackendMessage({
  type: 'rasterize_svgs', characterId: 'c', characterName: 'C', svgs: [{ markerN: 1, svg: '<svg/>', classification: 'simple', width: 1, height: 1 }],
});

test('SVG work shows during an import and nowhere else', () => {
  rasterize();
  expect(dialog().hidden).toBe(true);
  overlay.notifyImportStart('Example', 'drawer');
  progress('saving_payload', { message: 'Saving' });
  rasterize();
  expect(dialog().textContent).toContain('Rasterizing 1 SVG…');
  progress('done', { fraction: 1 });
  operation('repair', 'started', { message: 'Repairing' });
  rasterize();
  expect(dialog().textContent).toContain('Repairing');
});

test('a download that fails in another tab does not end this one', () => {
  overlay.notifyImportStart('Card', 'realm');
  overlay.setImportId('mine');
  const started = (requestId: string) => overlay.handleBackendMessage({ type: 'realm_download_started', requestId, ok: false, id: 'x', error: 'Gone' } as never);
  started('theirs');
  expect(currentTask()?.id).toBe('import');
  started('mine');
  expect(currentTask()).toBeNull();
  expect(dialog().textContent).toContain('Gone');
});
