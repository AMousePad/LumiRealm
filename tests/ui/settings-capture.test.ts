import { beforeEach, expect, test } from 'bun:test';
import { createAuxDebugPanel, type AuxDebugHandle } from '../../src/ui/aux-debug.js';
import type { BackendToFrontend } from '../../src/types/messages.js';
import { press, quietLog, usePage } from './settings-harness.js';

usePage();

let panel: AuxDebugHandle;
beforeEach(() => { panel = createAuxDebugPanel(quietLog); });

type Capture = Extract<BackendToFrontend, { type: 'aux_debug_capture' }>;
const capture = (more: Partial<Capture> = {}): void => panel.handleBackendMessage({
  type: 'aux_debug_capture', id: 1, ts: 0, kind: 'request', chatId: null, auxConnectionId: null, auxModelOverride: null, elapsedMs: null, payload: { a: '<b>x</b>' }, ...more,
});
const launcher = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('button[aria-controls="lumirealm-capture-panel"]')!;
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role=dialog][aria-labelledby="lumirealm-capture-title"]')!;
const button = (name: string): HTMLButtonElement => [...dialog().querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === name)!;
const shown = (node: HTMLElement): boolean => !node.closest('[hidden]');

test('stays invisible until the first capture and counts unread ones', () => {
  expect(shown(launcher())).toBe(false);
  capture();
  capture();
  expect(shown(launcher())).toBe(true);
  expect(shown(dialog())).toBe(false);
  expect(launcher().getAttribute('aria-label')).toBe('Model captures, 2 unread');
  launcher().click();
  capture();
  expect(launcher().getAttribute('aria-label')).toBe('Model captures');
  expect(launcher().getAttribute('aria-expanded')).toBe('true');
});

test('shows the newest 50, newest first, without dropping repeated ids', () => {
  for (let i = 0; i < 52; i++) capture({ elapsedMs: i });
  const rows = [...dialog().querySelectorAll('details')];
  expect(rows).toHaveLength(50);
  expect(rows[0]!.textContent).toContain('51ms');
  expect(rows[49]!.textContent).toContain('2ms');
  expect(launcher().getAttribute('aria-label')).toBe('Model captures, 52 unread');
});

test('describes each call and shows its payload as text', async () => {
  capture({ kind: 'error', channel: 'submodel', auxConnectionId: 'connection-id', auxModelOverride: 'vendor/x', chatId: 'chat-long-id', elapsedMs: 12 });
  const row = dialog().querySelector('details')!;
  expect(row.textContent).toMatch(/\d\d:\d\d:\d\d · submodel · conn=connecti… · model=vendor\/x · chat=chat-lon…/);
  row.open = true;
  row.dispatchEvent(new window.Event('toggle'));
  expect(row.querySelector('pre')!.textContent).toBe('{\n  "a": "<b>x</b>"\n}');
  expect(row.querySelector('pre b')).toBeNull();
});

test('Clear keeps the panel open, Escape closes it, and closing empty hides everything', () => {
  capture();
  launcher().click();
  button('Clear').click();
  expect(shown(dialog())).toBe(true);
  expect(dialog().textContent).toContain('under Diagnostics');
  press(dialog(), 'Escape');
  expect(shown(launcher())).toBe(false);
  capture();
  launcher().click();
  button('Close the panel').click();
  expect(shown(dialog())).toBe(false);
  expect(shown(launcher())).toBe(true);
  panel.destroy();
  expect(document.body.childElementCount).toBe(0);
});

test('Copy reports the result and does not open the entry', async () => {
  const copied: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
  try {
    capture({ payload: undefined });
    capture();
    launcher().click();
    button('Copy').click();
    await Bun.sleep(5);
    expect(copied).toEqual(['{\n  "a": "<b>x</b>"\n}']);
    expect(button('Copied!')).toBeDefined();
    expect(dialog().querySelector('details')!.open).toBe(false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
  }
});
