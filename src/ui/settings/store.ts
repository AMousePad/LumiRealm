import type { BackendToFrontend, FrontendToBackend } from '../../types/messages.js';
import { normalizeSettingsPatch } from '../../state/settings/settings-store.js';
import { createPendingState, type PendingState } from './pending.js';

export type Settings = Extract<BackendToFrontend, { type: 'settings_pushed' }>['settings'];
export type SettingsPatch = Extract<FrontendToBackend, { type: 'update_settings' }>['patch'];
export type Connection = Extract<BackendToFrontend, { type: 'connections_list_pushed' }>['connections'][number];

export interface SettingsStore extends Omit<PendingState<Settings>, 'edit' | 'renew'> {
  save(patch: SettingsPatch): void;
  /** Sends saves again that the connection may have lost. */
  resend(): void;
  subscribe(listener: () => void): void;
  close(): void;
}

export function createSettingsStore(send: (msg: FrontendToBackend) => void): SettingsStore {
  const listeners: (() => void)[] = [];
  const { edit, renew, ...state } = createPendingState<Settings>(() => { for (const listener of listeners) listener(); });
  let closed = false;
  return {
    ...state,
    save(patch) {
      // Removing a focused field from the page blurs it, which must not save.
      if (closed) return;
      edit(normalizeSettingsPatch(patch));
      send({ type: 'update_settings', patch });
    },
    resend() {
      const patch = renew();
      if (patch) send({ type: 'update_settings', patch });
    },
    subscribe(listener) { listeners.push(listener); },
    close() { closed = true; listeners.length = 0; },
  };
}
