import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import { createFrontendLuaUi } from '../../src/frontend-lua/ui';
import { FrontendLuaUnavailableError } from '../../src/core/errors';

test('Lua dialogs keep their line breaks and independent cancellation', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const window = new Window();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: window.document });
  const style = document.createElement('style');
  style.textContent = readFileSync(new URL('../../src/ui/styles/overlays.css', import.meta.url), 'utf8');
  document.head.appendChild(style);
  const modals: { root: HTMLElement; dismissed: boolean; dismiss(): void; onDismiss(callback: () => void): void }[] = [];
  const options: unknown[] = [];
  const ctx = { ui: { showModal(input: unknown) {
    options.push(input);
    const callbacks: (() => void)[] = [];
    const modal = { root: document.createElement('div'), dismissed: false,
      dismiss() { if (!this.dismissed) { this.dismissed = true; for (const callback of callbacks) callback(); } },
      onDismiss(callback: () => void) { callbacks.push(callback); },
      setTitle() {},
    };
    document.body.appendChild(modal.root);
    modals.push(modal); return modal;
  } } } as unknown as SpindleFrontendContext;
  const ui = createFrontendLuaUi(ctx);
  try {
    const alert = ui.api().alert!('Language changed').catch(error => error);
    const alertButton = window.document.querySelector('button')!;
    expect(modals[0]!.root.querySelector('[role=dialog]')!.getAttribute('aria-label')).toBeTruthy();
    expect(window.getComputedStyle(window.document.querySelector('p')!).whiteSpace).toBe('pre-wrap');
    alertButton.click();
    expect(await alert).toBeUndefined();
    modals.length = 0;
    const controller = new AbortController(), reason = new Error('Cancelled');
    const first = ui.api(controller.signal).prompt!('<b>Literal text</b>').catch(error => error);
    const second = ui.api().prompt!('Keep this prompt', 'value');
    expect(modals[0]!.root.querySelector('b')).toBeNull();
    controller.abort(reason);
    expect(await first).toBe(reason);
    expect(modals.map(modal => modal.dismissed)).toEqual([false]);
    modals[0]!.root.querySelector('button')!.click();
    expect(await second).toBe('value');
    const third = ui.api().prompt!('Close with runtime').catch(error => error);
    ui.dispose();
    expect(await third).toBeInstanceOf(FrontendLuaUnavailableError);
    expect(modals.every(modal => modal.dismissed)).toBe(true);
    await expect(ui.api(controller.signal).prompt!('Already cancelled')).rejects.toBe(reason);
    expect(modals).toHaveLength(2);
    for (let index = 0; index < 3; index++) {
      const selection = ui.api().pick!('Pick', ['Same', '', 'Same']);
      const buttons = modals.at(-1)!.root.querySelectorAll('button');
      expect(Array.from(buttons, button => button.textContent)).toEqual(['Same', '', 'Same']);
      buttons[index]!.click();
      expect(await selection).toBe(String(index));
    }
    const dismissed = ui.api().pick!('Pick', ['Same']);
    modals.at(-1)!.dismiss();
    expect(await dismissed).toBeNull();
    const escaped = ui.api().pick!('Pick', ['Same']);
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    expect(await escaped).toBeNull();
    const empty = ui.api().pick!('Pick', []);
    modals.at(-1)!.root.querySelector('button')!.click();
    expect(await empty).toBeNull();
    expect(options.every(item => (item as { persistent?: boolean }).persistent)).toBe(true);
  } finally {
    ui.dispose();
    if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document');
    await window.happyDOM.close();
  }
});
