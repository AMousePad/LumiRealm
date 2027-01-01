import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { BackendToFrontend } from '../types/messages.js';
import { filterBridgePermissions } from '../lumiagent/bridge-permissions.js';
import { el, notice } from './kit/elements.js';

export interface BridgeStatusBannerHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

const CALLER_NAMES: Readonly<Record<string, string>> = { lumiagent: 'LumiAgent', lumirealm: 'LumiRealm' };

function bannerBody(caller: string, missing: readonly string[]): HTMLElement {
  const names = missing.flatMap((name, index) => [index ? ', ' : null, el('code', 'lr-bridge-permission', name)]);
  return el('span', '', `LumiRealm is missing the ${missing.length === 1 ? 'permission' : 'permissions'} `, ...names,
    `, required for ${caller} communication. The agent integration will not work until this is granted in Lumiverse's extension panel.`);
}

export function setupBridgeStatusBanner(opts: {
  ctx: SpindleFrontendContext;
  log: { warn: (m: string, ...rest: unknown[]) => void };
}): BridgeStatusBannerHandle {
  let banner: HTMLElement | null = null;
  let shownKey: string | null = null;
  const dismissed = new Set<string>();

  function clear(): void {
    banner?.remove();
    banner = null;
    shownKey = null;
  }

  function show(caller: string, missing: readonly string[]): void {
    const key = JSON.stringify([caller, missing]);
    if (key === shownKey) return;
    clear();
    if (dismissed.has(key)) return;
    try {
      banner = el('aside', 'lr-surface lr-bridge-banner', notice(bannerBody(caller, missing), {
        tone: 'warn',
        title: `${caller} bridge offline`,
        onDismiss: () => { dismissed.add(key); clear(); },
      }));
      banner.setAttribute('aria-label', `${caller} bridge offline`);
      document.body.append(banner);
      shownKey = key;
    } catch (err) {
      opts.log.warn('bridge-status-banner: render failed', err);
      clear();
    }
  }

  return {
    handleBackendMessage(msg) {
      if (msg.type !== 'notify_bridge_status') return;
      const missing = filterBridgePermissions(msg.missingPermissions);
      if (!msg.offline || missing.length === 0) {
        dismissed.clear();
        clear();
        return;
      }
      show(msg.forCaller ? CALLER_NAMES[msg.forCaller] ?? msg.forCaller : 'extension', missing);
    },
    destroy: clear,
  };
}
