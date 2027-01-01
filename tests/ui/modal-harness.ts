import { Window } from 'happy-dom';
import type { SpindleFrontendContext, SpindleModalOptions } from 'lumiverse-spindle-types';
import type { FrontendLogger } from '../../src/log/frontend-log.js';
import type { FrontendToBackend } from '../../src/types/messages.js';

export interface ModalHarness {
  readonly win: Window;
  readonly ctx: SpindleFrontendContext;
  readonly log: FrontendLogger;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly sent: FrontendToBackend[];
  readonly errors: unknown[][];
  /** Options of every successful showModal call. */
  readonly options: SpindleModalOptions[];
  /** Roots of the modals on screen, oldest first. */
  roots(): HTMLElement[];
  dismiss(root: HTMLElement): void;
  button(text: string): HTMLButtonElement;
  failWith: Error | null;
  dispose(): Promise<void>;
}

/** A document and a host that allows two open modals, like Lumiverse. */
export function createModalHarness(): ModalHarness {
  const win = new Window({ url: 'https://lumiverse.test/' });
  const globals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: win, document: win.document, Node: win.Node })) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const sent: FrontendToBackend[] = [];
  const errors: unknown[][] = [];
  const options: SpindleModalOptions[] = [];
  const open = new Map<HTMLElement, () => void>();
  const harness: ModalHarness = {
    win, sent, errors, options, failWith: null,
    sendToBackend: msg => { sent.push(msg); },
    log: { error: (...args) => { errors.push(args); }, warn() {}, info() {}, debug() {}, trace() {} },
    ctx: { ui: { showModal(input: SpindleModalOptions) {
      if (harness.failWith) throw harness.failWith;
      if (open.size >= 2) throw new Error('Maximum of 2 stacked modals per extension');
      options.push(input);
      const root = document.createElement('div');
      document.body.append(root);
      const listeners = new Set<() => void>();
      const dismiss = (): void => {
        if (!open.delete(root)) return;
        root.remove();
        for (const listener of listeners) listener();
      };
      open.set(root, dismiss);
      return { root, modalId: `modal-${options.length}`, dismiss, setTitle() {}, onDismiss(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); } };
    } } } as unknown as SpindleFrontendContext,
    roots: () => [...open.keys()],
    dismiss: root => open.get(root)!(),
    button: text => Array.from(document.querySelectorAll('button')).find(node => node.textContent === text)!,
    async dispose() {
      await win.happyDOM.abort();
      for (const [key, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
  return harness;
}
