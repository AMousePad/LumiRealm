import { Window } from 'happy-dom';
import { mountChat } from '../../src/ui/chat/index.js';
import type { Panel } from '../../src/ui/panel.js';
import type { BackendToFrontend, FrontendToBackend, SidebarToggleWire, VariableScopes } from '../../src/types/messages.js';

export const LOG = { info() {}, warn() {}, error() {}, debug() {}, trace() {} };
const GLOBALS = ['document', 'window', 'HTMLTextAreaElement', 'requestAnimationFrame'] as const;

const mounted: Panel[] = [];

/** Installs a fresh page and returns the function that destroys its panels and restores the previous globals. */
export function installDom(): () => void {
  const page = new Window();
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = GLOBALS.map(name => [name, scope[name]] as const);
  Object.assign(scope, {
    document: page.document, window: page, HTMLTextAreaElement: page.HTMLTextAreaElement,
    requestAnimationFrame: (run: () => void) => { run(); return 0; },
  });
  return () => {
    for (const panel of mounted.splice(0)) panel.destroy();
    for (const [name, value] of before) if (value === undefined) delete scope[name]; else scope[name] = value;
    void page.happyDOM.abort();
  };
}

export interface ChatHarness {
  readonly root: HTMLElement;
  readonly panel: Panel;
  readonly sent: FrontendToBackend[];
  take(): FrontendToBackend[];
  open(chatId: string | null): void;
  push(msg: BackendToFrontend): void;
  values(seq: number, scopes: Partial<VariableScopes>, more?: { chatId?: string; ts?: number; localToggles?: { enabled: boolean; pinned: string[] } }): void;
  definitions(toggles: readonly SidebarToggleWire[], more?: { chatId?: string; seq?: number; ts?: number; attribution?: Record<string, { name: string; moduleId: string; translatedName?: string }> }): void;
  tab(name: string): HTMLButtonElement;
  button(name: string): HTMLButtonElement;
  /** The control that a visible label names. */
  control<T extends HTMLElement = HTMLInputElement>(label: string): T;
}

export function mount(chatId: string | null = 'chat-a'): ChatHarness {
  const root = document.createElement('div');
  document.body.append(root);
  const sent: FrontendToBackend[] = [];
  const panel = mountChat({ root, sendToBackend: msg => { sent.push(msg); }, log: LOG });
  mounted.push(panel);
  const named = (selector: string, name: string): HTMLButtonElement => {
    const found = [...root.querySelectorAll<HTMLButtonElement>(selector)]
      .find(node => (node.getAttribute('aria-label') ?? node.textContent ?? '').startsWith(name) && !node.closest('[hidden]'));
    if (!found) throw new Error(`no ${selector} named ${name}`);
    return found;
  };
  const harness: ChatHarness = {
    root, panel, sent,
    take: () => sent.splice(0),
    open: id => panel.setActiveChatId!(id),
    push: msg => panel.handleBackendMessage(msg),
    values: (seq, scopes, more = {}) => panel.handleBackendMessage({
      type: 'set_variables', chatId: more.chatId ?? 'chat-a', seq, ts: more.ts ?? 1, defaults: {},
      scopes: { local: {}, global: {}, chat: {}, ...scopes },
      ...(more.localToggles ? { localToggles: more.localToggles } : {}),
    }),
    definitions: (toggles, more = {}) => panel.handleBackendMessage({
      type: 'set_toggle_definitions', chatId: more.chatId ?? 'chat-a', seq: more.seq ?? 1, ts: more.ts ?? 1, toggles, attribution: more.attribution ?? {},
    }),
    tab: name => named('[role=tab]', name),
    button: name => named('button:not([role=tab])', name),
    control: <T extends HTMLElement>(text: string): T => {
      const label = [...root.querySelectorAll('label')].find(node => node.textContent === text);
      const control = label && (label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input'));
      if (!control) throw new Error(`no control labelled ${text}`);
      return control as unknown as T;
    },
  };
  if (chatId !== null) harness.open(chatId);
  return harness;
}

type TextControl = HTMLInputElement | HTMLTextAreaElement;

export function type(control: TextControl, text: string): void {
  if (document.activeElement !== control) control.focus();
  control.value = text;
  control.dispatchEvent(new (window as unknown as Window).Event('input', { bubbles: true }) as unknown as Event);
}

export function press(control: HTMLElement, key: string, more: Record<string, unknown> = {}): void {
  control.dispatchEvent(new (window as unknown as Window).KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }) as unknown as Event);
}

/** What a browser does when Enter or Tab leaves an edited field. */
export function leave(control: HTMLElement): void {
  control.dispatchEvent(new (window as unknown as Window).Event('change', { bubbles: true }) as unknown as Event);
  control.blur();
}

/** Runs every timer of at least `ms`, as if that much time had passed. */
export function holdTimers(ms: number): { elapse(): void; restore(): void } {
  const original = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const held = new Map<number, () => void>();
  let id = 1e9;
  globalThis.setTimeout = ((run: () => void, delay = 0, ...rest: unknown[]) => {
    if (delay < ms) return original.set(run, delay, ...rest);
    held.set(++id, run);
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: number) => { if (!held.delete(timer)) original.clear(timer); }) as typeof clearTimeout;
  return {
    elapse() { for (const [timer, run] of [...held]) if (held.delete(timer)) run(); },
    restore() { globalThis.setTimeout = original.set; globalThis.clearTimeout = original.clear; },
  };
}
