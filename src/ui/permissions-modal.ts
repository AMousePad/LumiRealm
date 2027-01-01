import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { button, el, notice } from './kit/elements.js';
import { dialogContent, openOwnedModal } from './owned-modal.js';

export interface PermissionsModalHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export function setupPermissionsModal(opts: {
  ctx: SpindleFrontendContext;
  sendToBackend: (msg: FrontendToBackend) => void;
  log: FrontendLogger;
}): PermissionsModalHandle {
  const { ctx, log } = opts;
  let current: { readonly key: string; readonly close: () => void } | null = null;
  let shownKey: string | null = null;

  function closeCurrent(): void {
    const previous = current;
    current = null;
    previous?.close();
  }

  function show({ missing, purposes }: Extract<BackendToFrontend, { type: 'notify_missing_permissions' }>): void {
    if (missing.length === 0) {
      closeCurrent();
      shownKey = null;
      return;
    }
    const key = [...missing].sort().join(',');
    if (key === (current?.key ?? shownKey)) return;
    closeCurrent();
    let closed = false;
    const close = openOwnedModal({
      ctx, log, name: 'permissions-modal',
      options: { title: 'LumiRealm: missing permissions', width: 520 },
      label: 'LumiRealm: missing permissions',
      failure: `LumiRealm is missing permissions: ${missing.join(', ')}. Grant them in the Extensions panel.`,
      build(dismiss) {
        const ok = button('Got it', dismiss, { variant: 'primary' });
        return {
          content: dialogContent([
            el('p', 'lr-dialog-lead', missing.length === 1
              ? 'LumiRealm needs one permission that hasn\'t been granted.'
              : `LumiRealm needs ${missing.length} permissions that haven't been granted.`),
            el('ul', 'lr-list lr-dialog-permissions', ...missing.map(permission =>
              el('li', '', el('strong', '', permission), purposes[permission] ? `: ${purposes[permission]}` : null))),
            notice(el('span', '', 'Grant them, then toggle LumiRealm ', el('strong', '', 'off and back on'), ' in the Extensions panel.'), { tone: 'warn' }),
          ], [ok]),
          focus: ok,
        };
      },
      onShown() { shownKey = key; },
      onClosed() { closed = true; if (current?.key === key) current = null; },
    });
    if (!closed) current = { key, close };
  }

  return {
    handleBackendMessage(msg) { if (msg.type === 'notify_missing_permissions') show(msg); },
    destroy: closeCurrent,
  };
}
