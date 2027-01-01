import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { button, el } from './kit/elements.js';
import { dialogContent, openOwnedModal } from './owned-modal.js';

export interface LegacyReimportModalHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export function setupLegacyReimportModal(opts: {
  ctx: SpindleFrontendContext;
  sendToBackend: (msg: FrontendToBackend) => void;
  log: FrontendLogger;
}): LegacyReimportModalHandle {
  const { ctx, log } = opts;
  const shown = new Set<string>();
  const open = new Map<string, () => void>();

  function show({ characterId, characterName }: Extract<BackendToFrontend, { type: 'notify_legacy_card_needs_reimport' }>): void {
    if (shown.has(characterId) || open.has(characterId)) return;
    let closed = false;
    const close = openOwnedModal({
      ctx, log, name: 'legacy-reimport-modal',
      options: { title: 'Legacy Card Detected', width: 460 },
      label: 'Legacy Card Detected',
      failure: `${characterName} was imported before LumiRealm 0.3.0. Re-import it if something renders incorrectly.`,
      build(dismiss) {
        const ok = button('Got it', dismiss, { variant: 'primary' });
        return {
          content: dialogContent([
            el('p', 'lr-dialog-lead', 'If you notice any issues with this card, please re-import it.'),
            el('p', 'lr-dialog-message', el('strong', '', characterName),
              ' was imported before LumiRealm 0.3.0. Future translator updates apply automatically only to cards imported on 0.3.0 or later.'),
            el('p', '', 'You only need to re-import this card if you notice something rendering incorrectly. This is a one-time prompt.'),
            el('p', 'lr-muted', 'Note: you will never need to re-import cards imported on 0.3.0 or later. This is a one-time improvement to our translator pipeline.'),
          ], [ok]),
          focus: ok,
        };
      },
      onShown() { shown.add(characterId); },
      onClosed() { closed = true; open.delete(characterId); },
    });
    if (!closed) open.set(characterId, close);
  }

  return {
    handleBackendMessage(msg) { if (msg.type === 'notify_legacy_card_needs_reimport') show(msg); },
    destroy() { for (const close of [...open.values()]) close(); },
  };
}
