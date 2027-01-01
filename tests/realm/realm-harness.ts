import { Window } from 'happy-dom';
import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import { setupRealmModal, type RealmFrontendDeps, type RealmFrontendHandle } from '../../src/realm/frontend.js';
import type { RealmCard, RealmFrontendToBackend } from '../../src/realm/messages.js';

export const CARD: RealmCard = {
  id: 'card-1', name: 'Example', desc: 'Description', img: '', tags: ['tag'], download: 1, hot: 0,
  hasLore: false, hasEmotion: false, hasAsset: false, type: 'character', viewScreen: 'none', license: '',
};

export interface RealmHarness {
  readonly win: Window;
  readonly realm: RealmFrontendHandle;
  readonly sent: RealmFrontendToBackend[];
  readonly errors: unknown[][];
  readonly viewRead: ReturnType<typeof Promise.withResolvers<unknown>>;
  readonly host: { saveError: Error | null; saved: unknown; full: boolean; modals: number; reconnect: () => void };
  reply(cards: readonly RealmCard[], options?: { requestId?: string; error?: string; additionalHTML?: string }): void;
  /** A control found by accessible name, tooltip or exact text. */
  control<T extends HTMLElement = HTMLButtonElement>(name: string): T;
  cards(): HTMLElement[];
  results(): HTMLElement;
  key(target: EventTarget, key: string, init?: Record<string, unknown>): boolean;
  type(input: HTMLInputElement, value: string): void;
  text(): string;
  dispose(): Promise<void>;
}

export function createRealmHarness(onImportStart?: RealmFrontendDeps['onImportStart']): RealmHarness {
  const win = new Window({ url: 'https://lumiverse.test/' });
  const globals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: win, document: win.document, Node: win.Node })) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const sent: RealmFrontendToBackend[] = [];
  const errors: unknown[][] = [];
  const viewRead = Promise.withResolvers<unknown>();
  const host = { saveError: null as Error | null, saved: undefined as unknown, full: false, modals: 0, reconnect: () => {} };
  const ctx = {
    settings: {
      get: () => viewRead.promise,
      set: async (_key: string, value: unknown) => { if (host.saveError) throw host.saveError; host.saved = value; },
    },
    dom: { addStyle: () => () => {} },
    events: { on: (name: string, handler: () => void) => { if (name === 'CONNECTED') host.reconnect = handler; return () => {}; } },
    ui: { showModal() {
      if (host.full) throw new Error('Maximum of 2 stacked modals per extension');
      host.modals++;
      const root = document.createElement('div');
      document.body.append(root);
      const listeners: (() => void)[] = [];
      return {
        root,
        onDismiss(listener: () => void) { listeners.push(listener); },
        dismiss() { if (!root.isConnected) return; root.remove(); for (const listener of listeners) listener(); },
      };
    } },
  } as unknown as SpindleFrontendContext;
  const realm = setupRealmModal({
    ctx, sendToBackend: msg => { sent.push(msg); }, ...(onImportStart ? { onImportStart } : {}),
    log: { info() {}, warn() {}, error(...args) { errors.push(args); } },
  });
  const results = (): HTMLElement => document.querySelector<HTMLElement>('[aria-busy][data-view]')!;
  return {
    win, realm, sent, errors, viewRead, host, results,
    reply(cards, { requestId = sent.filter(msg => msg.type === 'realm_search').at(-1)!.requestId, error, additionalHTML } = {}) {
      realm.handleBackendMessage({ type: 'realm_search_result', requestId, ok: !error, cards, ...(error ? { error } : {}), ...(additionalHTML ? { additionalHTML } : {}) });
    },
    control<T extends HTMLElement>(name: string): T {
      const found = Array.from(document.querySelectorAll<HTMLElement>('button, input'))
        .find(node => node.getAttribute('aria-label') === name || node.title === name || node.textContent === name);
      if (!found) throw new Error(`No control named ${name}`);
      return found as T;
    },
    cards: () => Array.from(results().querySelectorAll<HTMLElement>('[data-card-id]')),
    key(target, key, init = {}) {
      return target.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }) as unknown as Event);
    },
    type(input, value) {
      input.value = value;
      input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
    },
    text: () => document.body.textContent ?? '',
    async dispose() {
      realm.destroy();
      await win.happyDOM.abort();
      for (const [key, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}
