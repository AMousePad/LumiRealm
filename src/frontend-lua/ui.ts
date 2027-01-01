import type { SpindleFrontendContext, SpindleModalHandle } from 'lumiverse-spindle-types';
import type { HostApi } from '../interpreter/host.js';
import { button, el } from '../ui/kit/elements.js';
import { dialogContent, dismissOnEscape, optionList } from '../ui/owned-modal.js';
import { FrontendLuaUnavailableError } from '../core/errors.js';

type AlertMode = 'alert' | 'input' | 'select' | 'confirm';
interface AlertWaiter { mode: AlertMode; resolve(value: string | null): void; reject(error: unknown): void }

export function createFrontendLuaUi(ctx: SpindleFrontendContext) {
  const pending = new Set<AlertWaiter>();
  let modal: SpindleModalHandle | undefined;
  let current: AlertWaiter | undefined;
  let value: string | null = null;
  function show(title: string, message: string, choices: readonly string[], input?: string, signal?: AbortSignal, mode: AlertMode = 'alert'): Promise<string | null> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const cleanup = () => { pending.delete(waiter); signal?.removeEventListener('abort', abort); };
      const waiter = {
        mode,
        resolve(result: string | null) { cleanup(); resolve(result); },
        reject(error: unknown) { cleanup(); reject(error); },
      };
      const abort = () => { waiter.reject(signal!.reason); if (current === waiter) modal?.dismiss(); };
      pending.add(waiter);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        if (!modal) {
          // Risu's alerts ignore outside clicks.
          modal = ctx.ui.showModal({ title, width: 420, persistent: true });
          const stopEscape = dismissOnEscape(() => modal?.dismiss());
          modal.onDismiss(() => {
            stopEscape();
            modal = undefined;
            current = undefined;
            for (const call of pending) if (call.mode === 'alert') call.resolve(value);
          });
        } else {
          modal.setTitle(title);
        }
      } catch (error) {
        waiter.reject(error);
        return;
      }
      // Risu's alert store replaces the dialog; all waitAlert callers read its final result.
      if (current?.mode === 'alert') current.resolve('');
      current = waiter;
      value = null;
      const choose = (index: number) => {
        if (current !== waiter) return;
        value = mode === 'select' ? String(index) : mode === 'input' ? field!.value : mode === 'confirm' ? (index === 0 ? 'yes' : 'no') : '';
        modal!.dismiss();
      };
      let field: HTMLInputElement | undefined;
      if (input !== undefined) {
        field = el('input', 'lr-input');
        field.value = input;
        field.setAttribute('aria-label', message || title || 'Answer');
      }
      const body = [message ? el('p', 'lr-dialog-message', message) : null, field, mode === 'select' ? optionList(choices, choose) : null];
      const actions = mode === 'select' ? (choices.length ? [] : [button('Close', () => modal!.dismiss())]) : choices.map((choice, index) =>
        button(choice, () => choose(index), index === 0 ? { variant: 'primary' } : {}));
      const content = dialogContent(body, actions);
      content.setAttribute('role', 'dialog');
      content.setAttribute('aria-label', title || 'Message from this card');
      modal.root.replaceChildren(content);
      field?.focus();
      if (mode !== 'alert') void (async () => {
        // Match waitAlert polling so a synchronous replacement after dismissal remains pending.
        while (modal && pending.has(waiter)) await new Promise(resolve => setTimeout(resolve, 10));
        if (pending.has(waiter)) waiter.resolve(value);
      })();
    });
  }
  const api = (signal?: AbortSignal): NonNullable<HostApi['ui']> => ({
    alert: async message => { await show('', message, ['OK'], undefined, signal); },
    prompt: (message, value = '') => show('', message, ['OK'], value, signal, 'input'),
    pick: (title, values) => show(title, '', values, undefined, signal, 'select'),
    confirm: async message => await show('Confirm', message, ['Yes', 'No'], undefined, signal, 'confirm') === 'yes',
  });
  return { api, dispose() {
    for (const call of pending) call.reject(new FrontendLuaUnavailableError('The browser Lua runtime closed'));
    modal?.dismiss();
  } };
}
