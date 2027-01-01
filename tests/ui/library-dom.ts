import { Window } from 'happy-dom';
import { currentTask, finishTask } from '../../src/ui/busy.js';
import type { Panel } from '../../src/ui/panel.js';
import type { LibraryOptions } from '../../src/ui/library/index.js';
import type { BackendToFrontend, CardSummary, FrontendToBackend, ModuleSummary } from '../../src/types/messages.js';

const GLOBALS = ['window', 'document', 'requestAnimationFrame'] as const;
const originals = new Map<string, PropertyDescriptor | undefined>();
export let browser: Window;

export function openBrowser(): void {
  freeLock();
  browser = new Window({ url: 'https://example.test/' });
  const values = { window: browser, document: browser.document, requestAnimationFrame: browser.requestAnimationFrame.bind(browser) };
  for (const name of GLOBALS) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
  }
}

export function closeBrowser(): void {
  freeLock();
  browser.happyDOM.cancelAsync();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
}

function freeLock(): void {
  const task = currentTask();
  if (task) finishTask(task.id);
}

export const quietLog = { info() {}, warn() {}, error() {}, debug() {}, trace() {} };
export const tick = (ms = 0): Promise<void> => Bun.sleep(ms);

export interface Mounted {
  readonly root: HTMLElement;
  readonly panel: Panel;
  readonly sent: FrontendToBackend[];
  push(msg: BackendToFrontend): void;
  messages<T extends FrontendToBackend['type']>(type: T): Extract<FrontendToBackend, { type: T }>[];
}

export function mount(mountLibrary: (opts: LibraryOptions) => Panel, options: Partial<LibraryOptions> = {}): Mounted {
  const root = document.createElement('div');
  document.body.append(root);
  const sent: FrontendToBackend[] = [];
  const panel = mountLibrary({ root, log: quietLog, sendToBackend: msg => { sent.push(msg); }, onBrowseRealm() {}, onInspect() {}, ...options });
  return {
    root, panel, sent,
    push: msg => panel.handleBackendMessage(msg),
    messages: type => sent.filter(msg => msg.type === type) as never,
  };
}

/** Finds a button by its visible text or its accessible name. */
export function button(name: string, scope: ParentNode = document): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find(node => node.textContent?.trim() === name || node.getAttribute('aria-label') === name);
  if (!found) throw new Error(`No button "${name}" among: ${[...scope.querySelectorAll('button')].map(node => node.textContent?.trim() || node.getAttribute('aria-label')).join(', ')}`);
  return found;
}

export function region(name: string, scope: ParentNode = document): HTMLElement {
  const found = scope.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
  if (!found) throw new Error(`No region "${name}"`);
  return found;
}

export function tab(name: string, scope: ParentNode): HTMLButtonElement {
  return [...scope.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(node => node.textContent!.startsWith(name))!;
}

export function row(kind: 'character' | 'module', id: string, scope: ParentNode): HTMLDetailsElement {
  return scope.querySelector<HTMLDetailsElement>(`[data-${kind}-id="${id}"]`)!;
}

export function openRow(kind: 'character' | 'module', id: string, scope: ParentNode): HTMLDetailsElement {
  const node = row(kind, id, scope);
  node.querySelector('summary')!.click();
  return node;
}

export function picker(scope: ParentNode): { readonly trigger: HTMLButtonElement; readonly panel: HTMLElement; open(): void; options(): { value: string; text: string }[]; pick(value: string): void } {
  const trigger = scope.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!;
  const panel = document.getElementById(trigger.getAttribute('aria-controls')!)!;
  const open = (): void => { if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click(); };
  return {
    trigger, panel, open,
    options() { open(); return [...panel.querySelectorAll<HTMLElement>('[role=option]')].map(node => ({ value: node.dataset['value']!, text: node.textContent! })); },
    pick(value) { open(); panel.querySelector<HTMLElement>(`[role=option][data-value="${value}"]`)!.click(); },
  };
}

export const card = (id: string, name: string | null, more: Partial<CardSummary> = {}): CardSummary =>
  ({ character_id: id, character_name: name, translator_version: '1', uses_lua: false, stored_at: 1, ...more });

export const mod = (id: string, name: string, more: Partial<ModuleSummary> = {}): ModuleSummary => ({
  id, name, description: '', filename: `${id}.risum`, uploaded_at: 1, lorebook_count: 0, regex_count: 0, trigger_count: 0, asset_count: 0,
  low_level_access: false, has_cjs: false, ...more,
});
