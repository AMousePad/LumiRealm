import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { BackendToFrontend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { button, el } from './kit/elements.js';
import { dialogContent, openOwnedModal } from './owned-modal.js';

export interface PresetUpgradeModalHandle {
  show(msg: Extract<BackendToFrontend, { type: 'notify_legacy_preset_needs_upgrade' }>): void;
  destroy(): void;
}

export function setupPresetUpgradeModal({ ctx, log }: { ctx: SpindleFrontendContext; log: FrontendLogger }): PresetUpgradeModalHandle {
  const open = new Map<string, () => void>();
  return {
    show({ presetId, presetName }) {
      if (open.has(presetId)) return;
      let closed = false;
      const close = openOwnedModal({
        ctx, log, name: 'preset-upgrade-modal',
        options: { title: 'Older RisuAI preset', width: 460 },
        label: 'Older RisuAI preset',
        failure: `${presetName} was imported by an older LumiRealm version. Upgrade it in Library, Import.`,
        build(dismiss) {
          const ok = button('Got it', dismiss, { variant: 'primary' });
          return {
            content: dialogContent([
              el('p', 'lr-dialog-message', el('strong', '', presetName),
                ' was imported by an older LumiRealm version. It still works, but parts of it can behave differently from RisuAI.'),
              el('p', '', 'To upgrade it, open LumiRealm, Library, Import and pick the original .risup file. Your toggles and edits are kept.'),
            ], [ok]),
            focus: ok,
          };
        },
        onShown() {},
        onClosed() { closed = true; open.delete(presetId); },
      });
      if (!closed) open.set(presetId, close);
    },
    destroy() { for (const close of [...open.values()]) close(); },
  };
}
