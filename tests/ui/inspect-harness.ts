import { Window } from 'happy-dom';
import { mountInspect, type InspectPanel } from '../../src/ui/inspect/index.js';
import type {
  BackendToFrontend, CardSummary, FrontendToBackend, ModuleSummary, ViewerAssetEntry, ViewerData, ViewerSourceRef,
} from '../../src/types/messages.js';

export const wait = (ms = 0): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
export const C1: ViewerSourceRef = { kind: 'character', characterId: 'c1' };
export const C2: ViewerSourceRef = { kind: 'character', characterId: 'c2' };
export const M1: ViewerSourceRef = { kind: 'module', moduleId: 'm1' };

export function card(id: string, name: string | null = id, more: Partial<CardSummary> = {}): CardSummary {
  return { character_id: id, character_name: name, translator_version: '1', uses_lua: false, stored_at: 1, ...more };
}
export function mod(id: string, name = id, more: Partial<ModuleSummary> = {}): ModuleSummary {
  return {
    id, name, description: '', filename: `${id}.risum`, uploaded_at: 1, lorebook_count: 0, regex_count: 0, trigger_count: 0,
    asset_count: 0, low_level_access: false, has_cjs: false, ...more,
  };
}
export function viewer(source: ViewerSourceRef, more: Partial<ViewerData> = {}): ViewerData {
  return {
    source: { ...source, name: 'Name' } as ViewerData['source'], lorebook: [], regex: [], triggers: [], assets: [], cjs: null,
    backgroundHtml: null, defaultVariablesText: '', defaultVariablesUserEdited: false, ts: 1, fetchWarnings: [], ...more,
  };
}
export function asset(name: string, ext = 'png', multi = false): ViewerAssetEntry {
  return { name, ext, multi, url: `/api/v1/images/${name}` };
}

export interface Harness {
  readonly root: HTMLElement;
  readonly panel: InspectPanel;
  readonly win: Window;
  readonly sent: FrontendToBackend[];
  readonly opened: { book: string; entry?: string }[];
  /** Makes the next World Book Editor calls wait for this promise. */
  openResult: Promise<void>;
  push(...messages: BackendToFrontend[]): void;
  data(source: ViewerSourceRef, more?: Partial<ViewerData>): void;
  cards(...list: CardSummary[]): void;
  modules(list: ModuleSummary[], attached?: Record<string, { id: string; name: string }[]>): void;
  ofType<T extends FrontendToBackend['type']>(type: T): Extract<FrontendToBackend, { type: T }>[];
  /** A control by accessible name or visible text. Skips hidden ones. */
  control(name: string | RegExp, scope?: ParentNode): HTMLButtonElement;
  maybe(name: string | RegExp, scope?: ParentNode): HTMLButtonElement | null;
  section(label: string): void;
  sectionLabels(): string[];
  options(): { value: string; label: string; group: string }[];
  pick(value: string): void;
  type(input: HTMLInputElement | HTMLTextAreaElement, text: string): void;
  key(target: Element, key: string, more?: object): void;
  /** Opens a details element the way a click does. */
  expand(details: HTMLDetailsElement, open?: boolean): void;
  editor(): HTMLTextAreaElement;
  text(): string;
  close(): void;
}

export const confirms: string[] = [];
export const dialogs = { answer: true };

export function isShown(node: Element): boolean {
  return !node.closest('[hidden]');
}

export function mount(options: { size?: { width: number; height: number } } = {}): Harness {
  const win = new Window({ url: 'https://example.test/' });
  const size = options.size ?? { width: 520, height: 400 };
  confirms.length = 0;
  dialogs.answer = true;
  Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => size.width });
  Object.defineProperty(win.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => size.height });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globals: Record<string, unknown> = {
    window: win, document: win.document, HTMLElement: win.HTMLElement, navigator: win.navigator,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
    confirm: (text: string) => { confirms.push(text); return dialogs.answer; },
  };
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const root = document.createElement('div');
  document.body.append(root);
  const sent: FrontendToBackend[] = [];
  const quiet = (): void => {};
  const harness = { openResult: Promise.resolve(), opened: [] as Harness['opened'] };
  const panel = mountInspect({
    root, sendToBackend: msg => { sent.push(msg); },
    log: { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet },
    openWorldBookEditor: (book, entry) => { harness.opened.push({ book, ...(entry ? { entry } : {}) }); return harness.openResult; },
  });

  const maybe: Harness['maybe'] = (name, scope = root) => [...scope.querySelectorAll<HTMLButtonElement>('button, a')].find(node => {
    if (!isShown(node)) return false;
    return [node.getAttribute('aria-label'), node.textContent].some(text => typeof name === 'string' ? text === name : name.test(text ?? ''));
  }) ?? null;
  const control: Harness['control'] = (name, scope) => {
    const node = maybe(name, scope);
    if (!node) throw new Error(`No control named ${name}`);
    return node;
  };
  const tabs = (): HTMLButtonElement[] => [...root.querySelectorAll<HTMLButtonElement>('[role=tab]')].filter(isShown);
  const tabName = (node: Element): string => node.querySelector('span')!.textContent!;
  const trigger = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!;
  const popup = (): HTMLElement => document.getElementById(trigger().getAttribute('aria-controls')!)!;
  const fire = (target: Element, event: object): void => { target.dispatchEvent(event as Event); };

  return Object.assign(harness, {
    root, panel, win, sent,
    push(...messages: BackendToFrontend[]) { for (const msg of messages) panel.handleBackendMessage(msg); },
    data(source: ViewerSourceRef, more?: Partial<ViewerData>) { panel.handleBackendMessage({ type: 'viewer_data_pushed', data: viewer(source, more) }); },
    cards(...list: CardSummary[]) { panel.handleBackendMessage({ type: 'cards_updated', cards: list }); },
    modules(list: ModuleSummary[], attached?: Record<string, { id: string; name: string }[]>) {
      panel.handleBackendMessage({ type: 'modules_pushed', modules: list, ...(attached ? { attached_by_character: attached } : {}) } as BackendToFrontend);
    },
    ofType: ((type: string) => sent.filter(msg => msg.type === type)) as Harness['ofType'],
    control, maybe,
    section(label: string) {
      const tab = tabs().find(node => tabName(node) === label);
      if (!tab) throw new Error(`No section ${label}`);
      tab.click();
    },
    sectionLabels: () => tabs().map(tabName),
    options() {
      if (trigger().getAttribute('aria-expanded') !== 'true') trigger().click();
      let group = '';
      return [...popup().querySelectorAll('li')].flatMap(node => {
        if (node.getAttribute('role') === 'presentation') { group = node.textContent!; return []; }
        return node.getAttribute('role') === 'option' ? [{ value: node.dataset['value']!, label: node.querySelector('span')!.textContent!, group }] : [];
      });
    },
    pick(value: string) {
      if (trigger().getAttribute('aria-expanded') !== 'true') trigger().click();
      popup().querySelector<HTMLElement>(`[data-value="${value}"]`)!.click();
    },
    type(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
      input.value = text;
      fire(input, new win.Event('input', { bubbles: true }));
    },
    key(target: Element, key: string, more: object = {}) { fire(target, new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })); },
    expand(details: HTMLDetailsElement, open = true) {
      details.open = open;
      fire(details, new win.Event('toggle'));
    },
    editor() { return [...root.querySelectorAll('textarea')].find(isShown)!; },
    text: () => [...root.querySelectorAll('*')].filter(node => isShown(node) && node.children.length === 0).map(node => node.textContent).join(' '),
    close() {
      panel.destroy();
      void win.happyDOM.abort();
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete (globalThis as Record<string, unknown>)[name];
      }
    },
  });
}
