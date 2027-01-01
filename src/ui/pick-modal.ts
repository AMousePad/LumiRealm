import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { button } from './kit/elements.js';
import { dialogContent, openOwnedModal, optionList } from './owned-modal.js';

// The backend stops waiting after 120 seconds.
const WAIT_MS = 115_000;

export interface PickModalHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export function setupPickModal(opts: {
  ctx: SpindleFrontendContext;
  sendToBackend: (msg: FrontendToBackend) => void;
  log: FrontendLogger;
}): PickModalHandle {
  const { ctx, sendToBackend, log } = opts;
  const open = new Map<string, () => void>();

  function show({ requestId, title, options }: Extract<BackendToFrontend, { type: 'request_pick' }>): void {
    let chosen: string | null = null;
    let closed = false;
    const close = openOwnedModal({
      ctx, log, name: 'pick-modal', waitMs: WAIT_MS,
      options: { title: title || '', width: 420, persistent: true },
      expired: 'The card stopped waiting for your choice. Nothing was chosen.',
      label: title || 'Choose an option',
      failure: 'A card asked you to choose an option, but the dialog could not open. Nothing was chosen.',
      build(dismiss) {
        const list = optionList(options, index => { chosen = String(index); dismiss(); });
        return {
          content: dialogContent([options.length ? list : null], [button('Cancel', dismiss)]),
          focus: list.querySelector('button'),
        };
      },
      onClosed() {
        closed = true;
        open.delete(requestId);
        sendToBackend({ type: 'pick_resolved', requestId, value: chosen });
      },
    });
    if (!closed) open.set(requestId, close);
  }

  return {
    handleBackendMessage(msg) { if (msg.type === 'request_pick') show(msg); },
    destroy() { for (const close of [...open.values()]) close(); },
  };
}
