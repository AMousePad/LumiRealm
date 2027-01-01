import { button, el, group, notice, segments, skeleton, switchField, type SegmentItem } from '../kit/elements.js';
import type { Panel, PanelDeps } from '../panel.js';
import { errorOwner } from '../request-errors.js';
import { createActivity } from './activity.js';
import { mountCleanup } from './cleanup.js';
import { describeConnection, sentence } from './controls.js';
import { mountDiagnostics } from './diagnostics.js';
import { mountModels } from './models.js';
import { mountRepair } from './repair.js';
import { createSettingsStore, type Connection } from './store.js';

export interface SettingsPanel extends Panel {
  /** Opens the leftover image cleanup and starts a scan. */
  showMaintenance(): void;
}

type SectionId = 'models' | 'behavior' | 'maintenance' | 'diagnostics';

const SECTIONS: readonly SegmentItem<SectionId>[] = [
  { id: 'models', label: 'Models' },
  { id: 'behavior', label: 'Behavior' },
  { id: 'maintenance', label: 'Maintenance' },
  { id: 'diagnostics', label: 'Diagnostics' },
];

export function mountSettings({ root, sendToBackend, log }: PanelDeps): SettingsPanel {
  log.info('settings: mount');
  const store = createSettingsStore(sendToBackend);
  const activity = createActivity();
  const models = mountModels({ store, sendToBackend, log });
  const diagnostics = mountDiagnostics({ store, sendToBackend, log });
  const cleanup = mountCleanup({ activity, sendToBackend, log });
  const repair = mountRepair({ activity, sendToBackend, log });
  let saveError: string | null = null;
  let connections: readonly Connection[] | null = null;

  const behaviorSwitch = (key: 'legacyMediaFindings' | 'skipAssetThumbnails', label: string, hint: string) => switchField(label, hint, false, checked => {
    log.info(`settings: save ${key}=${checked}`);
    store.save({ [key]: checked });
  });
  const legacyMedia = behaviorSwitch('legacyMediaFindings', 'Legacy media findings', 'Asset macros only match exact names, as in older Risu versions. Turn on only if a card needs it.');
  const skipThumbnails = behaviorSwitch('skipAssetThumbnails', 'Skip asset thumbnails', 'Imports upload faster and take less disk space. Lumiverse shows the full-size image where it would use a thumbnail. Affects future imports only.');
  const behavior = el('div', 'lr-stack lr-columns',
    group('Risu parity', null, legacyMedia.root), group('Imports', null, skipThumbnails.root));

  const failure = el('div');
  const summary = el('p', 'lr-muted lr-aux-summary');
  const pills = segments('pills', 'Settings sections', SECTIONS, select);
  const contents: Record<SectionId, HTMLElement> = {
    models: models.root, behavior, maintenance: el('div', 'lr-stack lr-columns', cleanup.root, repair.root), diagnostics: diagnostics.root,
  };
  const loading = { models: skeleton(4, 'Loading settings'), behavior: skeleton(2, 'Loading settings') };
  const panels = new Map<SectionId, HTMLElement>();
  for (const { id } of SECTIONS) {
    const tab = pills.button(id);
    const panel = el('div', '', id in loading ? loading[id as keyof typeof loading] : null, contents[id]);
    panel.id = `lumirealm-settings-${id}`;
    tab.id = `${panel.id}-tab`;
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panels.set(id, panel);
  }
  const stack = el('div', 'lr-stack lr-settings', pills.root, failure, summary, ...panels.values());
  root.append(stack);

  function select(id: SectionId): void {
    pills.select(id);
    // The models section shows the same facts in its first group.
    summary.hidden = id !== 'diagnostics';
    for (const [key, panel] of panels) panel.hidden = key !== id;
    root.scrollTop = 0;
  }

  function renderSaveFailure(): void {
    if (!store.isRejected()) { failure.replaceChildren(); return; }
    if (failure.childElementCount) return;
    const message = saveError ?? 'LumiRealm did not confirm it';
    saveError = null;
    failure.replaceChildren(notice(`${sentence(message)} Try again.`, {
      tone: 'bad', title: 'Your last change was not saved',
      onDismiss() { store.clearRejected(); failure.replaceChildren(); },
    }));
  }

  function renderLoadFailure(message: string): void {
    const retry = button('Try again', () => { failure.replaceChildren(); sendToBackend({ type: 'request_settings' }); });
    failure.replaceChildren(notice(sentence(message), { tone: 'bad', title: 'Settings could not be loaded', actions: [retry] }));
  }

  function renderSummary(): void {
    const settings = store.get();
    summary.textContent = settings
      ? `Auxiliary connection: ${describeConnection(connections, settings.auxConnectionId)} · Model: ${settings.auxModelOverride ?? '(use connection default)'}`
      : 'Auxiliary connection: Loading…';
  }

  function requestSettings(): void {
    sendToBackend({ type: 'request_settings' });
    sendToBackend({ type: 'request_connections_list' });
    sendToBackend({ type: 'request_image_connections_list' });
  }

  function sync(): void {
    const settings = store.get();
    for (const key of ['models', 'behavior'] as const) {
      loading[key].hidden = settings !== null;
      contents[key].hidden = settings === null;
    }
    models.sync();
    diagnostics.sync();
    if (settings) {
      legacyMedia.input.checked = settings.legacyMediaFindings;
      skipThumbnails.input.checked = settings.skipAssetThumbnails;
    }
    renderSaveFailure();
    renderSummary();
  }

  store.subscribe(sync);
  select('models');
  sync();
  sendToBackend({ type: 'log_request_state' });
  requestSettings();
  log.info('settings: ready');

  return {
    showMaintenance() {
      select('maintenance');
      cleanup.reveal();
    },
    handleBackendMessage(msg) {
      switch (msg.type) {
        case 'settings_pushed':
          log.info(`settings: received auxConnectionId=${msg.settings.auxConnectionId ?? '<default>'} auxModelOverride=${msg.settings.auxModelOverride ?? '<connection>'}`);
          store.receive(msg.settings);
          break;
        case 'connections_list_pushed':
          log.info(`settings: received ${msg.connections.length} connections${msg.error ? `, error=${msg.error}` : ''}`);
          if (!msg.error) connections = msg.connections;
          models.setConnections(msg.connections, msg.error);
          renderSummary();
          break;
        case 'image_connections_list_pushed':
          log.info(`settings: received ${msg.connections.length} image connections${msg.error ? `, error=${msg.error}` : ''}`);
          models.setImageConnections(msg.connections, msg.error);
          break;
        case 'error':
          if (errorOwner(msg) !== 'settings') break;
          log.warn(`settings: ${msg.request} failed: ${msg.message}`);
          if (!store.get()) renderLoadFailure(msg.message);
          else if (msg.request === 'update_settings' && store.hasPending()) {
            saveError = msg.message;
            store.reject();
          }
          break;
        default:
          cleanup.handleBackendMessage(msg);
          repair.handleBackendMessage(msg);
          diagnostics.handleBackendMessage(msg);
      }
    },
    onReconnect() {
      log.info('settings: reconnected');
      store.resend();
      diagnostics.onReconnect();
      cleanup.onReconnect();
      repair.onReconnect();
      requestSettings();
    },
    destroy() {
      log.info('settings: destroy');
      store.close();
      activity.destroy();
      models.destroy();
      cleanup.destroy();
      repair.destroy();
      diagnostics.destroy();
      root.replaceChildren();
    },
  };
}
