import type { SpindleFrontendContext, SpindleModalHandle } from 'lumiverse-spindle-types';
import type { BackendToFrontend } from '../types/messages.js';
import type { FrontendLog } from './drawer.js';

export interface PresetUpgradeModalHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export function setupPresetUpgradeModal(opts: {
  ctx: SpindleFrontendContext;
  log: FrontendLog;
}): PresetUpgradeModalHandle {
  const { ctx, log } = opts;
  const open = new Map<string, SpindleModalHandle>();
  const shownLegacy = new Set<string>();
  const shownHostUpdate = new Set<string>();

  function showLegacyNotice(
    msg: Extract<BackendToFrontend, { type: 'notify_legacy_preset_needs_upgrade' }>,
  ): void {
    if (shownLegacy.has(msg.presetId)) return;
    shownLegacy.add(msg.presetId);

    let modal: SpindleModalHandle;
    try {
      modal = ctx.ui.showModal({ title: 'Legacy Preset Detected', width: 460 });
    } catch (err) {
      log.error('preset-upgrade-modal: showModal failed', err);
      return;
    }
    const key = `legacy:${msg.presetId}`;
    open.set(key, modal);

    const root = modal.root;
    root.classList.add('lr-alert-modal');

    const lead = document.createElement('p');
    lead.className = 'lr-alert-lead';
    lead.textContent = 'Upgrade this preset in place to enable full RisuAI runtime evaluation.';
    root.appendChild(lead);

    const context = document.createElement('p');
    context.className = 'lr-alert-message';
    const nameEl = document.createElement('span');
    nameEl.className = 'lr-alert-card-name';
    nameEl.textContent = msg.presetName;
    context.appendChild(nameEl);
    context.appendChild(
      document.createTextNode(
        ' was imported before verbatim preset storage shipped. Open LumiRealm Import -> Presets ' +
          'and upload the original .risup file onto this preset to upgrade it in place while keeping ' +
          'all toggle values, bindings, and custom edits.',
      ),
    );
    root.appendChild(context);

    const guidance = document.createElement('p');
    guidance.className = 'lr-alert-note';
    guidance.textContent = 'Your preset continues working in legacy mode until you upgrade. This is a one-time notice.';
    root.appendChild(guidance);

    const actions = document.createElement('div');
    actions.className = 'lr-alert-actions';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'lr-alert-ok';
    okBtn.textContent = 'Got it';
    okBtn.addEventListener('click', () => {
      try { modal.dismiss(); } catch { /* */ }
    });
    actions.appendChild(okBtn);
    root.appendChild(actions);

    modal.onDismiss(() => { open.delete(key); });
    queueMicrotask(() => { try { okBtn.focus(); } catch { /* */ } });
  }

  function showHostUpdateRequired(
    msg: Extract<BackendToFrontend, { type: 'notify_owned_preset_requires_host_update' }>,
  ): void {
    if (shownHostUpdate.has(msg.presetId)) return;
    shownHostUpdate.add(msg.presetId);

    let modal: SpindleModalHandle;
    try {
      modal = ctx.ui.showModal({ title: 'Lumiverse Update Required', width: 460 });
    } catch (err) {
      log.error('preset-upgrade-modal: showModal failed', err);
      return;
    }
    const key = `update:${msg.presetId}`;
    open.set(key, modal);

    const root = modal.root;
    root.classList.add('lr-alert-modal');

    const lead = document.createElement('p');
    lead.className = 'lr-alert-lead';
    lead.textContent = 'This Lumiverse version cannot evaluate verbatim RisuAI presets.';
    root.appendChild(lead);

    const context = document.createElement('p');
    context.className = 'lr-alert-message';
    const nameEl = document.createElement('span');
    nameEl.className = 'lr-alert-card-name';
    nameEl.textContent = msg.presetName;
    context.appendChild(nameEl);
    context.appendChild(
      document.createTextNode(
        ' uses LumiRealm owned runtime evaluation, which requires a newer Lumiverse build ' +
          'supporting owned-preset-evaluation-v1. Update Lumiverse before generating with this preset, ' +
          'or re-import the .risup on this host.',
      ),
    );
    root.appendChild(context);

    const actions = document.createElement('div');
    actions.className = 'lr-alert-actions';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'lr-alert-ok';
    okBtn.textContent = 'Understood';
    okBtn.addEventListener('click', () => {
      try { modal.dismiss(); } catch { /* */ }
    });
    actions.appendChild(okBtn);
    root.appendChild(actions);

    modal.onDismiss(() => { open.delete(key); });
    queueMicrotask(() => { try { okBtn.focus(); } catch { /* */ } });
  }

  return {
    handleBackendMessage(msg: BackendToFrontend): void {
      if (msg.type === 'notify_legacy_preset_needs_upgrade') showLegacyNotice(msg);
      else if (msg.type === 'notify_owned_preset_requires_host_update') showHostUpdateRequired(msg);
    },
    destroy(): void {
      for (const m of open.values()) {
        try { m.dismiss(); } catch { /* */ }
      }
      open.clear();
    },
  };
}
