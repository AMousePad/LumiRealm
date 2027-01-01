import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';

export type ErrorMessage = Extract<BackendToFrontend, { type: 'error' }>;

type Owner = 'settings' | 'chat' | 'inspect' | 'library';

const OWNERS: Partial<Record<FrontendToBackend['type'], Owner>> = {
  request_settings: 'settings',
  update_settings: 'settings',
  request_toggle_definitions: 'chat',
  request_variables_snapshot: 'chat',
  set_toggle: 'chat',
  set_local_toggles: 'chat',
  remove_local_toggle: 'chat',
  set_variable: 'chat',
  delete_variable: 'chat',
  request_viewer_data: 'inspect',
  add_assets: 'inspect',
  rename_asset: 'inspect',
  delete_assets: 'inspect',
  set_default_variables_text: 'inspect',
  set_background_html: 'inspect',
  set_module_background_embedding: 'inspect',
  set_trigger_lua: 'inspect',
};

/** The panel that shows this error. The library takes the ones no other panel can place. */
export function errorOwner(msg: ErrorMessage): Owner {
  return (msg.request && OWNERS[msg.request]) ?? 'library';
}

/** The message without the request name that some handlers put in front. */
export function errorText(msg: ErrorMessage): string {
  const prefix = `${msg.request}: `;
  return msg.message.startsWith(prefix) ? msg.message.slice(prefix.length) : msg.message;
}
