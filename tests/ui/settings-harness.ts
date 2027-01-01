import { afterEach, beforeEach } from 'bun:test';
import { Window } from 'happy-dom';
import { mountSettings, type SettingsPanel } from '../../src/ui/settings/index.js';
import { currentTask, finishTask } from '../../src/ui/busy.js';
import { DEFAULT_SETTINGS } from '../../src/state/settings/settings-store.js';
import type { Settings } from '../../src/ui/settings/store.js';
import type { BackendToFrontend, FrontendToBackend } from '../../src/types/messages.js';

export const quietLog = { info() {}, warn() {}, error() {}, debug() {}, trace() {} };
export const confirms: string[] = [];
export const answer = { confirm: true };

/** Installs a page with only the globals the panel is allowed to rely on. */
export function usePage(): void {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let win: Window;
  beforeEach(() => {
    win = new Window({ url: 'https://example.test/' });
    confirms.length = 0;
    answer.confirm = true;
    const globals: Record<string, unknown> = {
      window: win, document: win.document,
      requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
      confirm: (text: string) => { confirms.push(text); return answer.confirm; },
    };
    for (const [name, value] of Object.entries(globals)) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
  });
  afterEach(() => {
    for (const panel of mounted.splice(0)) panel.destroy();
    const task = currentTask();
    if (task) finishTask(task.id);
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
    win.close();
  });
}

const mounted: SettingsPanel[] = [];

export function settingsWith(patch: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, ...patch };
}

export interface Harness {
  readonly root: HTMLElement;
  readonly panel: SettingsPanel;
  readonly sent: FrontendToBackend[];
  push(...messages: BackendToFrontend[]): void;
  settings(patch?: Partial<Settings>): void;
  of<T extends FrontendToBackend['type']>(type: T): Extract<FrontendToBackend, { type: T }>[];
  button(name: string): HTMLButtonElement;
  input(name: string, at?: number): HTMLInputElement;
  tab(name: string): void;
  type(field: HTMLInputElement, text: string): void;
}

export function mount(): Harness {
  const root = document.createElement('div');
  document.body.append(root);
  const sent: FrontendToBackend[] = [];
  const panel = mountSettings({ root, sendToBackend: msg => { sent.push(msg); }, log: quietLog });
  mounted.push(panel);
  const push = (...messages: BackendToFrontend[]): void => { for (const msg of messages) panel.handleBackendMessage(msg); };
  return {
    root, panel, sent, push,
    settings: patch => push({ type: 'settings_pushed', settings: settingsWith(patch) }),
    of: type => sent.filter(msg => msg.type === type) as never,
    button(name) {
      const found = [...root.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === name);
      if (!found) throw new Error(`No button named ${name}`);
      return found;
    },
    input(name, at = 0) {
      const byLabel = [...root.querySelectorAll('input, textarea')].filter(node => node.getAttribute('aria-label') === name
        || [...root.querySelectorAll('label')].some(label => label.textContent === name && label.htmlFor === node.id && node.id));
      if (!byLabel[at]) throw new Error(`No field named ${name}`);
      return byLabel[at] as HTMLInputElement;
    },
    tab(name) { [...root.querySelectorAll<HTMLElement>('[role=tab]')].find(node => node.textContent === name)!.click(); },
    type(field, text) { field.focus(); field.value = text; fire(field, 'input'); },
  };
}

export function fire(node: EventTarget, type: string): void {
  node.dispatchEvent(new window.Event(type, { bubbles: true }));
}

export function press(node: EventTarget, key: string): void {
  node.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}
