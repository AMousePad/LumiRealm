import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { button, el, notice } from './kit/elements.js';
import { dialogContent, openOwnedModal } from './owned-modal.js';

// The backend stops waiting after 60 seconds.
const WAIT_MS = 55_000;

export interface AlertModalHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export function setupAlertModal(opts: {
  ctx: SpindleFrontendContext;
  sendToBackend: (msg: FrontendToBackend) => void;
  log: FrontendLogger;
}): AlertModalHandle {
  const { ctx, sendToBackend, log } = opts;
  const open = new Map<string, () => void>();

  function show({ requestId, message, kind }: Extract<BackendToFrontend, { type: 'request_alert' }>): void {
    let closed = false;
    const close = openOwnedModal({
      ctx, log, name: 'alert-modal', waitMs: WAIT_MS,
      options: { title: '', width: 380, persistent: true },
      label: kind === 'error' ? 'Error from this card' : 'Message from this card',
      failure: message,
      build(dismiss) {
        const ok = button('OK', dismiss, { variant: 'primary' });
        const text = kind === 'error' ? notice(message, { tone: 'bad' }) : el('p', '', message);
        text.classList.add('lr-dialog-message');
        return { content: dialogContent([text], [ok]), focus: ok };
      },
      onClosed() {
        closed = true;
        open.delete(requestId);
        sendToBackend({ type: 'alert_dismissed', requestId });
      },
    });
    if (!closed) open.set(requestId, close);
  }

  return {
    handleBackendMessage(msg) { if (msg.type === 'request_alert') show(msg); },
    destroy() { for (const close of [...open.values()]) close(); },
  };
}
