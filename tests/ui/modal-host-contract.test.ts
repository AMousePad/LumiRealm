import { afterEach, beforeEach, expect, jest, setSystemTime, test } from 'bun:test';
import type { SpindleModalOptions } from 'lumiverse-spindle-types';
import type { BackendToFrontend } from '../../src/types/messages.js';
import { setupAlertModal } from '../../src/ui/alert-modal.js';
import { setupLegacyReimportModal } from '../../src/ui/legacy-reimport-modal.js';
import { setupPermissionsModal } from '../../src/ui/permissions-modal.js';
import { setupPickModal } from '../../src/ui/pick-modal.js';
import { createModalHarness, type ModalHarness } from './modal-harness.js';

const ALERT: BackendToFrontend = { type: 'request_alert', requestId: 'alert-1', message: 'Line one\n<b>two</b>' };
const PICK: BackendToFrontend = { type: 'request_pick', requestId: 'pick-1', title: 'Pick', options: ['A'] };
const LEGACY: BackendToFrontend = { type: 'notify_legacy_card_needs_reimport', characterId: 'char-1', characterName: 'Example' };
const missing = (...names: string[]): BackendToFrontend => ({ type: 'notify_missing_permissions', missing: names, purposes: { images: 'save card images' } });

const cases: readonly { setup: typeof setupAlertModal; message: BackendToFrontend; expected: SpindleModalOptions }[] = [
  { setup: setupAlertModal, message: ALERT, expected: { title: '', width: 380, persistent: true } },
  { setup: setupPickModal, message: PICK, expected: { title: 'Pick', width: 420, persistent: true } },
  { setup: setupPermissionsModal, message: missing('images'), expected: { title: 'LumiRealm: missing permissions', width: 520 } },
  { setup: setupLegacyReimportModal, message: LEGACY, expected: { title: 'Legacy Card Detected', width: 460 } },
];

let h: ModalHarness;
let cleanups: (() => void)[];
beforeEach(() => { h = createModalHarness(); cleanups = []; });
afterEach(async () => {
  for (const cleanup of cleanups) cleanup();
  await h.dispose();
});

function setup(create: typeof setupAlertModal) {
  const controller = create(h);
  cleanups.push(() => controller.destroy());
  return controller;
}

test('each modal opens once with its exact host options, focuses its action and closes on destroy', async () => {
  for (const item of cases) {
    const controller = setup(item.setup);
    controller.handleBackendMessage(item.message);
    expect(h.options.at(-1)).toEqual(item.expected);
    expect(h.roots()).toHaveLength(1);
    const dialog = h.roots()[0]!.querySelector('[role=dialog]')!;
    expect(dialog.getAttribute('aria-label')).toBeTruthy();
    await Promise.resolve();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement!.tagName).toBe('BUTTON');
    controller.destroy();
    expect(h.roots()).toHaveLength(0);
  }
  expect(h.options).toHaveLength(cases.length);
});

test('a broken host is logged and shown, and only waiting card scripts get an answer', () => {
  h.failWith = new Error('modal unavailable');
  for (const item of cases) setup(item.setup).handleBackendMessage(item.message);
  expect(h.errors).toHaveLength(cases.length);
  expect(h.sent).toEqual([
    { type: 'alert_dismissed', requestId: 'alert-1' },
    { type: 'pick_resolved', requestId: 'pick-1', value: null },
  ]);
  expect(document.body.textContent).toContain('Line one');
  expect(document.body.textContent).toContain('LumiRealm is missing permissions: images.');
});

test('requests over the host limit wait their turn instead of being answered', async () => {
  const alerts = setup(setupAlertModal);
  const picks = setup(setupPickModal);
  const legacy = setup(setupLegacyReimportModal);
  for (const requestId of ['one', 'two', 'three']) alerts.handleBackendMessage({ type: 'request_alert', requestId, message: requestId });
  picks.handleBackendMessage(PICK);
  legacy.handleBackendMessage(LEGACY);
  legacy.handleBackendMessage(LEGACY);
  expect(h.roots()).toHaveLength(2);
  expect(h.sent).toHaveLength(0);
  expect(h.errors).toHaveLength(0);
  h.dismiss(h.roots()[0]!);
  await Bun.sleep(300);
  expect(h.roots()[1]!.textContent).toContain('three');
  h.dismiss(h.roots()[0]!);
  h.dismiss(h.roots()[0]!);
  await Bun.sleep(300);
  expect(h.options.slice(3).map(options => options.title)).toEqual(['Pick', 'Legacy Card Detected']);
  h.button('A').click();
  expect(h.sent.at(-1)).toEqual({ type: 'pick_resolved', requestId: 'pick-1', value: '0' });
  expect(h.sent).toHaveLength(4);
});

test('a waiting alert is answered and shown another way before the backend gives up', async () => {
  const alerts = setup(setupAlertModal);
  for (const requestId of ['one', 'two']) alerts.handleBackendMessage({ type: 'request_alert', requestId, message: requestId });
  setup(setupLegacyReimportModal).handleBackendMessage(LEGACY);
  alerts.handleBackendMessage(ALERT);
  setSystemTime(new Date(Date.now() + 56_000));
  try {
    await Bun.sleep(300);
  } finally { setSystemTime(); }
  expect(h.sent).toEqual([{ type: 'alert_dismissed', requestId: 'alert-1' }]);
  expect(h.errors).toHaveLength(1);
  expect(document.querySelector('[role=status]')!.textContent).toContain('Line one');
});

test('destroying a modal that is still waiting answers its request', async () => {
  const blocker = setup(setupAlertModal);
  for (const requestId of ['one', 'two']) blocker.handleBackendMessage({ type: 'request_alert', requestId, message: requestId });
  const picks = setup(setupPickModal);
  picks.handleBackendMessage(PICK);
  picks.destroy();
  expect(h.sent).toEqual([{ type: 'pick_resolved', requestId: 'pick-1', value: null }]);
  blocker.destroy();
  await Bun.sleep(300);
  expect(h.options).toHaveLength(2);
});

test('alerts show literal text, mark errors and answer once however they close', () => {
  const alerts = setup(setupAlertModal);
  alerts.handleBackendMessage(ALERT);
  expect(h.roots()[0]!.textContent).toContain('Line one\n<b>two</b>');
  h.button('OK').click();
  alerts.handleBackendMessage({ type: 'request_alert', requestId: 'alert-2', message: 'Broken', kind: 'error' });
  expect(h.roots()[0]!.querySelector('[role=alert]')!.textContent).toBe('Broken');
  h.dismiss(h.roots()[0]!);
  alerts.destroy();
  expect(h.sent).toEqual(['alert-1', 'alert-2'].map(requestId => ({ type: 'alert_dismissed', requestId })));
});

test('Escape closes the newest script dialog, and only script dialogs', () => {
  const escape = (): void => { document.dispatchEvent(new h.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event); };
  setup(setupAlertModal).handleBackendMessage(ALERT);
  setup(setupPickModal).handleBackendMessage(PICK);
  escape();
  expect(h.sent).toEqual([{ type: 'pick_resolved', requestId: 'pick-1', value: null }]);
  escape();
  expect(h.sent).toHaveLength(2);
  setup(setupLegacyReimportModal).handleBackendMessage(LEGACY);
  escape();
  expect(h.roots()).toHaveLength(1);
});

test('a choice nobody makes closes with a message once the script stops waiting', () => {
  jest.useFakeTimers();
  try {
    setup(setupPickModal).handleBackendMessage(PICK);
    jest.advanceTimersByTime(116_000);
    expect(h.roots()).toHaveLength(0);
    expect(h.sent).toEqual([{ type: 'pick_resolved', requestId: 'pick-1', value: null }]);
    expect(document.querySelector('[role=status]')!.textContent).toContain('The card stopped waiting for your choice.');
  } finally { jest.useRealTimers(); }
});

test('closing a dialog returns focus to where it was', async () => {
  const field = document.body.appendChild(document.createElement('textarea'));
  field.focus();
  setup(setupAlertModal).handleBackendMessage(ALERT);
  await Promise.resolve();
  expect(document.activeElement).not.toBe(field);
  h.button('OK').click();
  expect(document.activeElement).toBe(field);
});

test('releasing a text selection on the backdrop does not reach the host', () => {
  setup(setupAlertModal).handleBackendMessage(ALERT);
  const text = h.roots()[0]!.querySelector('p')!;
  let clicks = 0;
  document.body.addEventListener('click', event => { if (event.target === document.body) clicks++; });
  const fire = (target: Element, type: string) => target.dispatchEvent(new h.win.Event(type, { bubbles: true, composed: true }) as unknown as Event);
  fire(text, 'pointerdown');
  fire(document.body, 'click');
  expect(clicks).toBe(0);
  fire(document.body, 'pointerdown');
  fire(document.body, 'click');
  expect(clicks).toBe(1);
});

test('the legacy notice shows once per character and names the release', () => {
  const legacy = setup(setupLegacyReimportModal);
  legacy.handleBackendMessage(LEGACY);
  const text = h.roots()[0]!.textContent!;
  expect(text).toContain('Example was imported before LumiRealm 0.3.0.');
  expect(text).toContain('you will never need to re-import cards imported on 0.3.0 or later');
  expect(text).not.toContain('today');
  h.button('Got it').click();
  legacy.handleBackendMessage(LEGACY);
  expect(h.roots()).toHaveLength(0);
  legacy.handleBackendMessage({ ...LEGACY, characterId: 'char-2' } as BackendToFrontend);
  expect(h.roots()).toHaveLength(1);
  legacy.destroy();
  expect(h.sent).toHaveLength(0);
});

test('a notice the host refused is offered again', () => {
  const legacy = setup(setupLegacyReimportModal);
  const permissions = setup(setupPermissionsModal);
  h.failWith = new Error('modal unavailable');
  legacy.handleBackendMessage(LEGACY);
  permissions.handleBackendMessage(missing('images'));
  h.failWith = null;
  legacy.handleBackendMessage(LEGACY);
  permissions.handleBackendMessage(missing('images'));
  expect(h.roots()).toHaveLength(2);
});

test('the permissions notice follows the missing set', () => {
  const permissions = setup(setupPermissionsModal);
  permissions.handleBackendMessage(missing('images', 'chats'));
  const first = h.roots()[0]!;
  expect(first.textContent).toContain('LumiRealm needs 2 permissions that haven\'t been granted.');
  expect(Array.from(first.querySelectorAll('li'), node => node.textContent)).toEqual(['images: save card images', 'chats']);
  expect(first.textContent).toContain('toggle LumiRealm off and back on in the Extensions panel.');
  permissions.handleBackendMessage(missing('chats', 'images'));
  expect(h.roots()).toEqual([first]);
  h.button('Got it').click();
  permissions.handleBackendMessage(missing('images', 'chats'));
  expect(h.roots()).toHaveLength(0);
  permissions.handleBackendMessage(missing('images'));
  expect(h.roots()).toHaveLength(1);
  expect(h.roots()[0]!.textContent).toContain('needs one permission');
  permissions.handleBackendMessage(missing());
  expect(h.roots()).toHaveLength(0);
  permissions.handleBackendMessage(missing('images'));
  expect(h.roots()).toHaveLength(1);
  expect(h.sent).toHaveLength(0);
});
