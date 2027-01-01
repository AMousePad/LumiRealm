import type { SpindleFrontendContext, SpindleModalHandle, SpindleModalOptions } from 'lumiverse-spindle-types';
import type { FrontendLogger } from '../log/frontend-log.js';
import { el, type Child } from './kit/elements.js';
import { showToast } from './kit/toast.js';
import { guardModalPressRelease } from './modal-press-guard.js';

const RETRY_MS = 250;

/** Call the result to put focus back where it was. */
export function rememberFocus(): () => void {
  const previous = document.activeElement as HTMLElement | null;
  return () => { if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true }); };
}

const escapable: (() => void)[] = [];

function onEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  escapable.at(-1)!();
}

/** The host gives persistent modals no way out of their own. Returns the function that stops listening. */
export function dismissOnEscape(dismiss: () => void): () => void {
  if (!escapable.length) document.addEventListener('keydown', onEscape, true);
  escapable.push(dismiss);
  return () => {
    const at = escapable.indexOf(dismiss);
    if (at < 0) return;
    escapable.splice(at, 1);
    if (!escapable.length) document.removeEventListener('keydown', onEscape, true);
  };
}

/** Message, then actions. Shared by the backend dialogs and the card script dialogs. */
export function dialogContent(body: readonly Child[], actions: readonly HTMLButtonElement[]): HTMLDivElement {
  return el('div', 'lr-surface lr-dialog', ...body, actions.length ? el('div', 'lr-actions lr-actions-end', ...actions) : null);
}

/** One row per option, in order, reporting its index. Duplicate and empty labels stay separate choices. */
export function optionList(options: readonly string[], onPick: (index: number) => void): HTMLDivElement {
  return el('div', 'lr-list lr-dialog-options', ...options.map((label, index) => {
    const node = el('button', 'lr-row lr-dialog-option', label);
    node.type = 'button';
    if (!label.trim()) node.setAttribute('aria-label', `Option ${index + 1}, no text`);
    node.addEventListener('click', () => onPick(index));
    return node;
  }));
}

export interface OwnedModalRequest {
  readonly ctx: SpindleFrontendContext;
  readonly log: FrontendLogger;
  readonly name: string;
  readonly options: SpindleModalOptions;
  /** Accessible name when the host title is empty. */
  readonly label: string;
  /** Shown as a toast when the modal cannot open. */
  readonly failure: string;
  build(dismiss: () => void): { readonly content: HTMLElement; readonly focus: HTMLElement | null };
  onShown?(): void;
  /** Runs exactly once, also when the modal was cancelled while waiting or could not be shown. */
  onClosed?(): void;
  /** Gives up waiting for a free slot after this long. */
  readonly waitMs?: number;
  /** Closes a modal that is still open after `waitMs`, and shows this as a toast. */
  readonly expired?: string;
}

interface Waiting { readonly attempt: () => boolean; readonly expire: () => boolean }

const waiting: Waiting[] = [];
let retryTimer: ReturnType<typeof setInterval> | undefined;

function retryWaiting(): void {
  for (const entry of [...waiting]) if (entry.expire()) waiting.splice(waiting.indexOf(entry), 1);
  while (waiting.length && waiting[0]!.attempt()) waiting.shift();
  if (waiting.length) return;
  clearInterval(retryTimer);
  retryTimer = undefined;
}

// The host allows two modals per extension and reports the limit only through this error text.
const isModalLimit = (err: unknown): boolean => err instanceof Error && /maximum of \d+ stacked modals/i.test(err.message);

/** Opens a modal, waiting in line while the host's limit is reached. Returns a function that closes or cancels it. */
export function openOwnedModal(request: OwnedModalRequest): () => void {
  const { ctx, log, name } = request;
  const deadline = request.waitMs === undefined ? Infinity : Date.now() + request.waitMs;
  let modal: SpindleModalHandle | null = null;
  let closed = false;
  const finish = (): void => {
    if (closed) return;
    closed = true;
    request.onClosed?.();
  };

  function fail(reason: unknown): void {
    log.error(`${name}: showModal failed`, reason);
    showToast(request.failure);
    finish();
  }

  /** False means the host is full and the request should keep its place in line. */
  function attempt(): boolean {
    if (closed) return true;
    const restoreFocus = rememberFocus();
    try {
      modal = ctx.ui.showModal(request.options);
    } catch (err) {
      if (isModalLimit(err)) return false;
      fail(err);
      return true;
    }
    const shown = modal;
    const { content, focus } = request.build(() => shown.dismiss());
    content.setAttribute('role', 'dialog');
    content.setAttribute('aria-label', request.label);
    shown.root.append(content);
    const removeGuard = guardModalPressRelease(shown.root);
    const stopEscape = request.options.persistent ? dismissOnEscape(() => shown.dismiss()) : null;
    const expiry = request.expired === undefined ? undefined : setTimeout(() => {
      shown.dismiss();
      showToast(request.expired!);
    }, deadline - Date.now());
    shown.onDismiss(() => {
      clearTimeout(expiry);
      stopEscape?.();
      removeGuard();
      restoreFocus();
      finish();
    });
    request.onShown?.();
    queueMicrotask(() => focus?.focus());
    return true;
  }

  const entry: Waiting = {
    attempt,
    expire() {
      if (Date.now() < deadline) return false;
      fail('no other dialog closed in time');
      return true;
    },
  };
  if (waiting.length || !attempt()) {
    log.info(`${name}: waiting for another dialog to close`);
    waiting.push(entry);
    retryTimer ??= setInterval(retryWaiting, RETRY_MS);
  }
  return () => {
    const at = waiting.indexOf(entry);
    if (at >= 0) waiting.splice(at, 1);
    if (modal) modal.dismiss();
    else finish();
  };
}
