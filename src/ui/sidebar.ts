import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { BackendToFrontend, FrontendToBackend, ViewerSourceRef } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { el, iconButton, segments, type SegmentItem } from './kit/elements.js';
import type { ImportHooks, Panel, PanelDeps } from './panel.js';
import { mountCompatWarnings } from './compat-warnings.js';
import { mountLibrary } from './library/index.js';
import { mountInspect, type InspectPanel } from './inspect/index.js';
import { mountChat } from './chat/index.js';
import { mountSettings, type SettingsPanel } from './settings/index.js';
import LUMIREALM_ICON_SVG from './icons/sidebar.svg' with { type: 'text' };

export type SidebarViewId = 'library' | 'inspect' | 'chat' | 'settings';

const TABS: readonly SegmentItem<SidebarViewId>[] = [
  { id: 'library', label: 'Library', icon: 'library', title: 'Your characters and modules, and importing new ones.' },
  { id: 'inspect', label: 'Inspect', icon: 'inspect', title: 'Look inside a character or module.' },
  { id: 'chat', label: 'Chat', icon: 'chat', title: 'Toggles and variables for the open chat.' },
];
const VIEW_IDS: readonly SidebarViewId[] = ['library', 'inspect', 'chat', 'settings'];

// The installed types predate ctx.host.surfaces.
interface WorldBookEditorHost {
  readonly surfaces?: {
    invoke(ref: { readonly kind: 'modal'; readonly id: 'world_book_editor' }, params: { readonly id: string; readonly entryId?: string }): void | Promise<void>;
  };
}

export interface SidebarHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  setActiveChatId(chatId: string | null): void;
  show(id: SidebarViewId): void;
  current(): SidebarViewId;
  /** Header slot for controls owned by other features. */
  readonly headerActions: HTMLElement;
  destroy(): void;
}

export interface CreateSidebarOptions extends ImportHooks {
  readonly ctx: SpindleFrontendContext;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
  readonly onBrowseRealm: () => void;
  readonly initialView?: SidebarViewId;
}

export function createSidebar(opts: CreateSidebarOptions): SidebarHandle {
  const { ctx, sendToBackend, log } = opts;
  const tab = ctx.ui.registerDrawerTab({
    id: 'lumirealm',
    title: 'LumiRealm',
    shortName: 'LumiRealm',
    description: 'Run RisuAI .charx cards and .risum modules in Lumiverse.',
    keywords: [
      'risu', 'charx', 'risum', 'module', 'import', 'translate', 'lua', 'lumirealm', 'realm',
      'variables', 'vars', 'toggles', 'assets', 'triggers', 'settings', 'aux', 'logs', 'repair',
    ],
    iconSvg: LUMIREALM_ICON_SVG,
  });

  const tabs = segments('tabs', 'LumiRealm', TABS, show);
  const headerActions = el('div', 'lr-actions');
  const gear = iconButton('settings', 'LumiRealm settings', () => show(view === 'settings' ? lastTab : 'settings'));
  const banners = el('div', 'lr-banners');
  const views = el('div', 'lr-views');
  const root = el('div', 'lr-root', el('header', 'lr-bar', tabs.root, headerActions, gear), banners, views);
  tab.root.append(root);
  const unmountCompatWarnings = mountCompatWarnings(banners);

  const hosts = new Map<SidebarViewId, HTMLDivElement>();
  for (const id of VIEW_IDS) {
    const host = el('div', 'lr-view');
    host.dataset['view'] = id;
    host.id = `lumirealm-view-${id}`;
    host.hidden = true;
    if (id === 'settings') {
      host.setAttribute('role', 'region');
      host.setAttribute('aria-label', 'Settings');
      gear.setAttribute('aria-controls', host.id);
    } else {
      const button = tabs.button(id);
      button.id = `lumirealm-tab-${id}`;
      button.setAttribute('aria-controls', host.id);
      host.setAttribute('role', 'tabpanel');
      host.setAttribute('aria-labelledby', button.id);
    }
    hosts.set(id, host);
    views.append(host);
  }

  const panels = new Map<SidebarViewId, Panel>();
  const scroll = new Map<SidebarViewId, number>();
  let view: SidebarViewId = opts.initialView ?? 'library';
  let lastTab: SidebarViewId = view === 'settings' ? 'library' : view;
  let activeChatId: string | null = null;
  // A panel mounted after these arrived would otherwise wait for the next push.
  let lastActiveChat: BackendToFrontend | null = null;
  let lastCards: BackendToFrontend | null = null;

  async function openWorldBookEditor(worldBookId: string, entryId?: string): Promise<void> {
    const surfaces = (ctx.host as unknown as WorldBookEditorHost).surfaces;
    if (!surfaces) throw new Error('Lumiverse host action API is unavailable');
    await surfaces.invoke({ kind: 'modal', id: 'world_book_editor' }, { id: worldBookId, ...(entryId ? { entryId } : {}) });
  }

  function inspect(source: ViewerSourceRef): void {
    show('inspect');
    (panels.get('inspect') as InspectPanel).showSource(source);
  }

  function mountPanel(id: SidebarViewId): Panel {
    const deps: PanelDeps = { root: hosts.get(id)!, sendToBackend, log };
    switch (id) {
      case 'library': return mountLibrary({ ...deps, ...opts, root: deps.root, onInspect: inspect });
      case 'inspect': return mountInspect({ ...deps, openWorldBookEditor });
      case 'chat': return mountChat(deps);
      case 'settings': return mountSettings(deps);
    }
  }

  function ensureMounted(id: SidebarViewId): void {
    if (panels.has(id)) return;
    const panel = mountPanel(id);
    panels.set(id, panel);
    panel.setActiveChatId?.(activeChatId);
    for (const msg of [lastCards, lastActiveChat]) if (msg) panel.handleBackendMessage(msg);
  }

  function show(id: SidebarViewId): void {
    const previous = hosts.get(view)!;
    if (!previous.hidden) scroll.set(view, previous.scrollTop);
    view = id;
    if (id !== 'settings') lastTab = id;
    tabs.select(id === 'settings' ? null : id);
    gear.setAttribute('aria-pressed', String(id === 'settings'));
    ensureMounted(id);
    for (const [key, host] of hosts) host.hidden = key !== id;
    hosts.get(id)!.scrollTop = scroll.get(id) ?? 0;
  }

  const offConnected = ctx.events.on('CONNECTED', () => {
    for (const [id, panel] of panels) {
      try { panel.onReconnect?.(); } catch (err) { log.error(`sidebar: ${id} panel threw on reconnect`, err); }
    }
  });

  // The library seeds the card list as soon as the extension loads.
  ensureMounted('library');
  show(view);

  return {
    handleBackendMessage(msg) {
      if (msg.type === 'set_active_chat') lastActiveChat = msg;
      if (msg.type === 'cards_updated') lastCards = msg;
      if (msg.type === 'open_settings_cleanup') {
        try { tab.activate(); } catch (err) { log.warn('sidebar: tab.activate threw', err); }
        show('settings');
        (panels.get('settings') as SettingsPanel).showMaintenance();
      }
      for (const [id, panel] of panels) {
        try { panel.handleBackendMessage(msg); } catch (err) { log.error(`sidebar: ${id} panel threw on ${msg.type}`, err); }
      }
    },
    setActiveChatId(chatId) {
      activeChatId = chatId;
      for (const [id, panel] of panels) {
        try { panel.setActiveChatId?.(chatId); } catch (err) { log.error(`sidebar: ${id} panel threw on chat change`, err); }
      }
    },
    show,
    current: () => view,
    headerActions,
    destroy() {
      for (const [id, panel] of panels) {
        try { panel.destroy(); } catch (err) { log.error(`sidebar: ${id} panel threw on destroy`, err); }
      }
      panels.clear();
      offConnected();
      unmountCompatWarnings();
      root.remove();
      tab.destroy();
    },
  };
}
